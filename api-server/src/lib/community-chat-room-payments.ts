import sharp from 'sharp';
import { transaction } from './community';
import { fail } from './community';
import { communityChatRoomProofObject } from './bulletin-storage';

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const RECEIPT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function completeCommunityChatRoomReceiptUpload(requestId: string, ownerId: string, clientId: string) {
  const source = communityChatRoomProofObject(`${requestId}/${clientId}/source`);
  const result = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-receipt:${requestId}`]);
    const request = (await db.query<{
      requester_id: string; status: string; receipt_client_id: string | null; receipt_content_type: string | null;
      receipt_size: number | null; receipt_ready: boolean;
    }>(`SELECT requester_id,status,receipt_client_id,receipt_content_type,receipt_size,receipt_ready
      FROM community_chat_room_requests WHERE id=$1 FOR UPDATE`, [requestId])).rows[0];
    if (!request || request.requester_id !== ownerId) return fail(404, 'Oda isteği bulunamadı.');
    if (request.receipt_ready && request.receipt_client_id === clientId) return { ready: true, cleanupSource: true };
    if (request.status !== 'pending') return fail(409, 'Sonuçlandırılmış oda isteğine resim eklenemez.');
    if (request.receipt_client_id !== clientId || !request.receipt_content_type || !request.receipt_size) {
      return fail(409, 'Resim yüklemesi bulunamadı. Aynı yüklemeyi yeniden başlat.');
    }
    if (!RECEIPT_TYPES.has(request.receipt_content_type)
      || request.receipt_size < 1 || request.receipt_size > MAX_RECEIPT_BYTES) {
      return fail(400, 'Resim türü veya boyutu geçersiz.');
    }

    const [metadata] = await source.getMetadata();
    if (Number(metadata.size) !== request.receipt_size) return fail(400, 'Yüklenen resmin boyutu doğrulanamadı.');
    const [bytes] = await source.download({ start: 0, end: MAX_RECEIPT_BYTES - 1 });
    if (bytes.length !== request.receipt_size || bytes.length > MAX_RECEIPT_BYTES) {
      return fail(400, 'Yüklenen resmin boyutu geçersiz.');
    }
    const validHeader = request.receipt_content_type === 'image/jpeg'
      ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : request.receipt_content_type === 'image/png'
        ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!validHeader) return fail(400, 'JPG, PNG veya WebP biçiminde geçerli bir resim seç.');

    const normalized = await sharp(bytes, { failOn: 'error', limitInputPixels: 20_000_000, animated: false })
      .rotate().resize({ width: 1400, height: 1800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 84, mozjpeg: true }).toBuffer();
    if (!normalized.length || normalized.length > MAX_RECEIPT_BYTES) return fail(400, 'İşlenmiş resim boyutu geçersiz.');
    await communityChatRoomProofObject(`${requestId}/${clientId}/receipt.jpg`).save(normalized, {
      resumable: false,
      contentType: 'image/jpeg',
      metadata: { cacheControl: 'private,no-store' },
    });
    const updated = await db.query(`UPDATE community_chat_room_requests SET receipt_ready=true
      WHERE id=$1 AND requester_id=$2 AND status='pending' AND receipt_client_id=$3 RETURNING id`,
    [requestId, ownerId, clientId]);
    if (!updated.rowCount) return fail(409, 'Oda isteği değişti. İstek listesini yenileyip kontrol et.');
    return { ready: true, cleanupSource: true };
  });
  if (result.cleanupSource) await source.delete({ ignoreNotFound: true });
  return { ready: result.ready };
}
