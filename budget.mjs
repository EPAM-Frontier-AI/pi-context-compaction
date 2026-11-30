// Deterministic local budget units, not provider tokens.
export function estimateRequest(payload) {
  const serialized = JSON.stringify(payload);
  if (!serialized) throw new Error('Unsupported request payload');
  const copy = JSON.parse(serialized);
  if (!copy || typeof copy !== 'object' || !Array.isArray(copy.messages)) throw new Error('Unsupported request messages');
  let images = 0;
  for (const message of copy.messages) {
    if (!message || typeof message !== 'object' || typeof message.role !== 'string') throw new Error('Unsupported message');
    const content = message.content;
    if (content == null || typeof content === 'string') continue;
    if (!Array.isArray(content)) throw new Error('Unsupported message content');
    for (const part of content) {
      if (!part || typeof part !== 'object') throw new Error('Unsupported content part');
      if (part.type === 'text' && typeof part.text === 'string') continue;
      if (part.type !== 'image_url' || !part.image_url || typeof part.image_url.url !== 'string') {
        throw new Error('Unsupported multimodal content');
      }
      const match = /^(data:image\/(?:png|jpeg|gif|webp);base64,)([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url.url);
      if (!match || match[2].length % 4 !== 0 || Buffer.from(match[2], 'base64').toString('base64') !== match[2]) {
        throw new Error('Unsupported image URL');
      }
      part.image_url.url = match[1];
      images++;
    }
  }
  return Math.ceil(Buffer.byteLength(JSON.stringify(copy), 'utf8') / 4) + images * 1600;
}
