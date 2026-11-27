import {randomUUID} from 'node:crypto';
import {z} from 'zod';

const defaults = [
  {_id:'first-chapter',name:'First Chapter Circle',icon:'book-outline',description:'A verse-by-verse reading group for beginners.'},
  {_id:'before-work',name:'Before Work Satsang',icon:'sunny-outline',description:'Five minutes of Bhagwad Gita study before the day starts.'},
  {_id:'families',name:'Bhagwad Gita for Families',icon:'people-outline',description:'Share practical ways to discuss the Bhagwad Gita at home.'}
];
const groupId = z.string().regex(/^[a-z0-9-]{1,64}$/);
const messageId = z.string().regex(/^[a-z0-9-]{10,80}$/);

export function registerCommunity(app,{auth,requireAccess,userCollection,fail}) {
  const groups = () => userCollection('community_groups');
  const messages = () => userCollection('community_messages');
  let setup;
  async function prepare(_req,_res,next) {
    setup ||= Promise.all([
      groups().bulkWrite(defaults.map(({_id,...display}) => ({updateOne:{
        filter:{_id},update:{$set:{...display,recommended:true},$setOnInsert:{memberIds:[]}},upsert:true
      }}))),
      messages().createIndex({groupId:1,createdAt:-1,_id:-1})
    ]).catch(error => {setup=undefined;throw error;});
    await setup;
    next();
  }
  function summarize(group,userId) {
    return {id:group._id,name:group.name,description:group.description,icon:group.icon,
      members:group.memberIds.length,joined:group.memberIds.includes(userId)};
  }
  async function member(req,_res,next) {
    const id = groupId.parse(req.params.id);
    const group = await groups().findOne({_id:id,memberIds:req.user._id},{projection:{_id:1}});
    if (!group) throw fail(403,'Join this group to read or send messages.');
    req.communityGroup = id;
    next();
  }
  app.use('/community-api',auth,requireAccess,prepare,(_req,res,next) => {
    res.set('Cache-Control','no-store');
    next();
  });
  app.get('/community-api/groups',async (req,res) => {
    const rows = await groups().find().sort({recommended:-1,name:1}).toArray();
    res.json(rows.map(group => summarize(group,req.user._id)));
  });
  app.post('/community-api/groups',async (req,res) => {
    const {name} = z.object({name:z.string().trim().min(1).max(60)}).parse(req.body);
    const group = {_id:randomUUID(),name,description:'A community practice circle.',icon:'people-outline',memberIds:[req.user._id]};
    await groups().insertOne(group);
    res.status(201).json(summarize(group,req.user._id));
  });
  app.put('/community-api/groups/:id/membership',async (req,res) => {
    const id = groupId.parse(req.params.id);
    const {joined} = z.object({joined:z.boolean()}).parse(req.body);
    const criteria = {_id:id};
    const action = joined ? {$addToSet:{memberIds:req.user._id}} : {$pull:{memberIds:req.user._id}};
    const result = await groups().findOneAndUpdate(criteria,action,{returnDocument:'after'});
    if (!result) throw fail(404,'Group unavailable.');
    res.json(summarize(result,req.user._id));
  });
  app.get('/community-api/groups/:id/messages',member,async (req,res) => {
    const rows = await messages().find({groupId:req.communityGroup})
      .sort({createdAt:-1,_id:-1}).limit(100).toArray();
    res.json(rows.reverse().map(({_id,authorId,author,text,createdAt}) =>
      ({id:_id,author,text,createdAt,mine:authorId===req.user._id})));
  });
  app.post('/community-api/groups/:id/messages',member,async (req,res) => {
    const {id,text} = z.object({id:messageId,text:z.string().trim().min(1).max(1000)}).parse(req.body);
    const authorId = req.user._id;
    const key = JSON.stringify([req.communityGroup,authorId,id]);
    const record = await messages().findOneAndUpdate({_id:key},{$setOnInsert:{
      groupId:req.communityGroup,authorId,author:req.user.name || 'Member',text,createdAt:new Date()
    }},{upsert:true,returnDocument:'after'});
    res.status(201).json({id:key,author:record.author,text:record.text,createdAt:record.createdAt,mine:true});
  });
}
