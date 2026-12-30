// سيرفر ماتشات «سيرك الأسئلة»: بيوصّل رسايل اللاعبين اللي في نفس الماتش لبعض، ومبيحفظش حاجة.
// الرسايل متشفّرة من عند اللاعب والمفتاح في لينك الدعوة، فالسيرفر نفسه ميقدرش يقراها.
import { DurableObject } from 'cloudflare:workers';

// المواقع المسموحلها تستخدم السيرفر. لو الموقع بقى ليه دومين تاني، زوّده هنا.
// appassets.androidplatform.net هو عنوان اللعبة جوه تطبيق الأندرويد (عنوان عام لكل تطبيقات الأندرويد اللي بنفس الطريقة).
const SITES = [/^https:\/\/jimz-(admin|games)\.youssifmedhat113\.workers\.dev$/, /^https:\/\/youssifmedhat113\.github\.io$/, /^https:\/\/appassets\.androidplatform\.net$/];
const ROOM = 12;          // أقصى عدد أجهزة في الماتش الواحد
const SIZE = 48 * 1024;   // أكبر رسالة
const RATE = 25;          // رسايل في الثانية لكل جهاز

export default {
  async fetch(request, env) {
    const url = new URL(request.url), room = /^\/r\/([0-9a-f]{24})$/.exec(url.pathname);
    if (!room) return new Response(url.pathname === '/' ? 'سيرفر الماتشات شغال' : 'مش موجود', { status: url.pathname === '/' ? 200 : 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' } });
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('websocket only', { status: 426 });
    const from = request.headers.get('origin') || '';
    if (!SITES.some(s => s.test(from)) && !(env.TEST && /^http:\/\/localhost:/.test(from))) return new Response('site not allowed', { status: 403 });
    // جهاز واحد بيخدم كل الماتشات: حد Cloudflare المجاني اليومي بيكفي جهاز واحد شغال 24 ساعة
    return env.HUB.get(env.HUB.idFromName('hub'), { locationHint: 'me' }).fetch(request);
  },
};

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rate = new WeakMap();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const room = new URL(request.url).pathname.slice(3);
    if (this.ctx.getWebSockets(room).length >= ROOM) return new Response('room full', { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [room]);
    server.serializeAttachment({ room });
    return new Response(null, { status: 101, webSocket: client });
  }

  send(ws, room, data) {
    for (const other of this.ctx.getWebSockets(room)) if (other !== ws) try { other.send(data); } catch { }
  }

  // أول بايت: 0 = رسالة «خرجت» تتحفظ لحد ما الجهاز يفصل، 1 = رسالة توصل لباقي الماتش دلوقتي
  webSocketMessage(ws, data) {
    if (typeof data === 'string' || data.byteLength < 2) return;
    if (data.byteLength > SIZE) return ws.close(1009, 'too big');
    const now = Date.now(), r = this.rate.get(ws) || { at: now, n: 0 };
    if (now - r.at >= 1000) { r.at = now; r.n = 0; }
    this.rate.set(ws, r);
    if (++r.n > RATE) return;
    const { room } = ws.deserializeAttachment(), kind = new Uint8Array(data, 0, 1)[0], body = data.slice(1);
    if (kind === 1) this.send(ws, room, body);
    else if (kind === 0 && body.byteLength <= 512) ws.serializeAttachment({ room, bye: body });
  }

  gone(ws) {
    const a = ws.deserializeAttachment();
    if (!a?.bye) return;
    ws.serializeAttachment({ room: a.room });
    this.send(ws, a.room, a.bye);
  }
  webSocketClose(ws, code) { this.gone(ws); try { ws.close(code === 1006 || code === 1005 ? 1000 : code); } catch { } }
  webSocketError(ws) { this.gone(ws); }
}
