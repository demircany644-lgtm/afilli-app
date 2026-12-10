import app from '../src/app.ts';
import { sweepCommunityChatMedia } from '../src/lib/community-chat-media.ts';

const port = Number(process.env.PORT ?? 5083);
app.post('/api/__test/community-chat-media-sweep', async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
    res.json(await sweepCommunityChatMedia(undefined, ids));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});
const server = app.listen(port, '127.0.0.1', () => console.log(`LOCAL_API_READY ${port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
