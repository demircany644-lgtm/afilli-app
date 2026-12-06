import app from '../src/app.ts';

const port = Number(process.env.PORT ?? 5083);
const server = app.listen(port, '127.0.0.1', () => console.log(`LOCAL_API_READY ${port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
