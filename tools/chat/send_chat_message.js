import { registerTool } from '../registry.js';

async function sendChatMessage(game, payload = {}) {
  const whisper = payload.whisper_gm
    ? ChatMessage.getWhisperRecipients('GM').map((u) => u.id)
    : [];
  const msg = await ChatMessage.create({
    content: payload.content,
    speaker: { alias: payload.speaker || 'Game Master' },
    whisper,
  });
  return { messageId: msg.id, status: 'sent' };
}

registerTool('send_chat_message', sendChatMessage);
