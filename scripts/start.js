import app from '../src/server.js';

const port = Number(process.env.PORT || 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid PORT');
const server = app.listen(port,'0.0.0.0',() => {
  console.log('Bhagwad Gita listening on http://localhost:'+port);
  console.log('API health check on http://localhost:'+port+'/health');
});
server.on('error',error => {
  console.error(error.code === 'EADDRINUSE'
    ? 'Port '+port+' is already in use. Stop the other server and run npm start again.'
    : error.message);
  process.exitCode = 1;
});
