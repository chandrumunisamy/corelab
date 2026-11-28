import { createApp } from '../../src/app.ts';

const { app, db } = createApp({ dbPath: process.argv[2], authMode: 'demo' });
const server = app.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') process.send?.(address.port);
});
process.on('disconnect', () => server.close(() => db.close()));
