export const chapterCounts = [47,72,43,42,29,47,30,28,34,42,55,20,34,27,20,24,28,78];
export const practices = [
  {id:'morning', title:'Morning intention', detail:'Take a quiet minute to choose one action you can do with care today.'},
  {id:'meditation', title:'Quiet meditation', detail:'Sit comfortably. Notice your breath and gently return to it when your attention moves.'},
  {id:'japa', title:'Naam Japa', detail:'Use the counter to keep track of your repetitions.'},
  {id:'evening', title:'Evening reflection', detail:'Recall one moment when you acted with care. Write what you would like to carry into tomorrow.'}
];
export const plans = [
  {id:'action', title:'Act with care', description:'A short reading journey about effort and outcomes.', verses:['2:47','2:48','3:19']},
  {id:'mind', title:'Steady the mind', description:'Reflect on how attention returns through practice.', verses:['6:25','6:26','6:35']}
];
export const languages = ['sa','hi','en','hi-Latn'];
export function dayKey(zone='UTC', at=new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);
  return ['year','month','day'].map(key => parts.find(part => part.type === key).value).join('-');
}
