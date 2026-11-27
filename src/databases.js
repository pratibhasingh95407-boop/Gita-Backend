import {MongoClient} from 'mongodb';

const env = process.env;
const gitaUri = env.GITA_MONGODB_URI || env.MONGODB_URI;
const gitaName = env.GITA_MONGODB_DB || env.MONGODB_DB || 'gita_chat';

export function connectGita() {
  return connect(gitaUri,gitaName);
}

export function connectUsers() {
  return connect(env.USER_MONGODB_URI,env.USER_MONGODB_DB || 'gita_chat_users');
}

function connect(uri,name) {
  if (!uri) return null;
  const client = new MongoClient(uri,{serverSelectionTimeoutMS:5000});
  return {client,db:client.db(name)};
}
