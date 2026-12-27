import { connectDatabase, checkDatabase, disconnectDatabase } from './connection.js';

try {
  const status = await connectDatabase();
  if (status === 'unconfigured') {
    console.error('MONGODB_URI is not configured.');
    process.exitCode = 1;
  } else if (await checkDatabase()) {
    console.log('MongoDB ping succeeded.');
  } else {
    console.error('MongoDB is not connected.');
    process.exitCode = 1;
  }
} catch {
  console.error('MongoDB connectivity check failed. Check the URI and Atlas configuration.');
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
