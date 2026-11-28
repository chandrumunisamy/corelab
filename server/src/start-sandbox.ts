import app from './public-sandbox.ts';

const port = Number(process.env.PORT || '3001');
app.listen(port, process.env.CORELAB_HOST || '127.0.0.1', () => {
  console.log('CoreLab public sandbox API listening on port ' + port);
});
