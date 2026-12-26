import WebSocket from 'ws';
import { exactLinks, lab, tls } from './profile.js';

// One request per socket: MeshCentral 1.3.2 does not echo responseid for meshes.
export function request(username, password, command, site = lab) {
  const auth = [username, password].map(s => Buffer.from(s).toString('base64')).join(',');
  const ws = new WebSocket(site.origin.replace(/^https:/, 'wss:') + '/control.ashx', {
    ...tls(site),
    headers: { 'x-meshauth': auth }, maxPayload: 1024 * 1024,
    perMessageDeflate: false, followRedirects: false,
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new DOMException('MeshCentral timed out', 'TimeoutError')), 15000);
    let info, authorized = false;
    const fail = () => reject(new Error(authorized ? 'Disconnected' : 'Reader session failed'));
    ws.on('error', reject);
    ws.on('close', fail);
    ws.on('message', data => {
      let msg;
      try { msg = JSON.parse(data); } catch { return fail(); }
      if (!msg || msg.action === 'close') return fail();
      if (msg.action === 'serverinfo') info = msg.serverinfo;
      if (msg.action === 'userinfo' && !authorized) {
        const user = msg.userinfo;
        if (user?._id !== 'user//mcp-reader' || user.siteadmin || (site.groups && !exactLinks(user, site.groups, 0))) {
          return reject(new Error('Reader scope changed'));
        }
        authorized = true;
        if (command.action !== 'serverinfo') ws.send(JSON.stringify(command));
      }
      if (!authorized) return;
      if (command.action === 'serverinfo' && info) resolve({ serverinfo: info });
      else if (msg.action === command.action) resolve(msg);
    });
    ws.once('close', () => clearTimeout(timer));
  }).finally(() => ws.terminate());
}
