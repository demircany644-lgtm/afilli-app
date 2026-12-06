import assert from 'node:assert/strict';
import { isCommunityChatVoiceDurationMs } from '../src/lib/community-chat-media.ts';

assert.equal(isCommunityChatVoiceDurationMs(999), false);
assert.equal(isCommunityChatVoiceDurationMs(1_000), true);
assert.equal(isCommunityChatVoiceDurationMs(60_000), true);
assert.equal(isCommunityChatVoiceDurationMs(60_001), false);
assert.equal(isCommunityChatVoiceDurationMs(1_000.5), false);
assert.equal(isCommunityChatVoiceDurationMs(null), false);
assert.equal(isCommunityChatVoiceDurationMs(Number.NaN), false);
console.log('PASS writer-room audio duration policy accepts only whole milliseconds from 1–60 seconds');
