// Altos Origen: sitio estático + registro de pedidos Fácil Fit en D1 + panel /admin
import PRECIOS from './precios.json';
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function eq(a, b) {
  const x = new TextEncoder().encode(a || ''), y = new TextEncoder().encode(b || '');
  if (x.length !== y.length) return false;
  let r = 0; for (let i = 0; i < x.length; i++) r |= x[i] ^ y[i]; return r === 0;
}

async function limitar(env, binding, key) {
  try { if (env[binding]) { const { success } = await env[binding].limit({ key }); return success; } } catch (e) {}
  return true;
}
const ipDe = req => req.headers.get('cf-connecting-ip') || 'local';
async function sha(t) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 32); }
const r2 = v => Math.round(v * 100) / 100;
const tel10 = t => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };

const normCode = c => (typeof c === 'string' ? c.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24) : '');
async function buscarCodigo(env, c) {
  const code = normCode(c); if (!code) return null;
  return await env.DB.prepare('SELECT codigo, nutriologo, porcentaje FROM codigos WHERE codigo = ?1 AND activo = 1').bind(code).first();
}

async function guardar(req, env) {
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) return J({ ok: false }, 403);
  if (!(await limitar(env, 'RL_PEDIDO', ipDe(req)))) return J({ ok: false, error: 'limite' }, 429);
  const raw = await req.text();
  if (raw.length > 80000) return J({ ok: false }, 413);
  let d; try { d = JSON.parse(raw); } catch { return J({ ok: false }, 400); }
  if (d.acepta !== true) return J({ ok: false, error: 'aviso' }, 400);
  const nombre = str(d.nombre, 80);
  // El servidor recalcula cada precio con su propia lista: no confía en lo que manda el navegador.
  const alertas = [];
  const productos = (Array.isArray(d.productos) ? d.productos.slice(0, 80) : []).map(p => {
    const id = str(p?.id, 80), o = PRECIOS[id];
    if (!o) { alertas.push('producto desconocido'); return null; }
    const q = Number.isInteger(p?.q) && p.q >= 1 && p.q <= 99 ? p.q : null;
    let g = 0;
    if (!o.u) { g = Number.isInteger(p?.g) ? p.g : null; const [a, b] = o.cut ? [250, 350] : [30, 3000]; if (g === null || g < a || g > b) g = null; }
    if (q === null || g === null) { alertas.push('cantidad inválida'); return null; }
    const pr = o.pres && o.pres.includes(p?.pr) ? p.pr : '';
    const sub = o.p == null ? null : r2(o.u ? o.p * q : o.p * g * q / 1000);
    if (sub !== null && num(p?.sub) !== null && Math.abs(num(p.sub) - sub) > 0.01) alertas.push('precio distinto en ' + o.n);
    return { id, n: o.n, pr, g: o.u ? null : g, q, u: o.u ? (q === 1 ? o.u : o.u + (o.u === 'docena' ? 's' : 's')) : '', sub };
  }).filter(Boolean);
  if (!nombre || !productos.length) return J({ ok: false }, 400);
  const cod = await buscarCodigo(env, d.codigo);
  const bruto = r2(productos.reduce((a, p) => a + (p.sub || 0), 0));
  const descuento = cod ? r2(bruto * cod.porcentaje / 100) : null;
  const totalSrv = r2(bruto - (descuento || 0));
  if (num(d.total) !== null && Math.abs(num(d.total) - totalSrv) > 0.02) alertas.push('total distinto (' + num(d.total) + ')');
  // Evita duplicados por doble toque: mismo pedido en los últimos 3 minutos.
  const huella = await sha(nombre + '|' + tel10(d.whatsapp) + '|' + JSON.stringify(productos) + '|' + str(d.cuando, 160));
  const dup = await env.DB.prepare("SELECT id FROM pedidos WHERE huella = ?1 AND creado > datetime('now','-3 minutes')").bind(huella).first();
  if (dup) return J({ ok: true, duplicado: true });
  await env.DB.prepare(`INSERT INTO pedidos (nombre, whatsapp, entrega, direccion, cuando, nutriologo, notas, productos, porciones, gramos, total, mensaje, codigo, descuento, alerta, huella)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`).bind(
    nombre, tel10(d.whatsapp) || str(d.whatsapp, 20), str(d.entrega, 60), str(d.direccion, 200), str(d.cuando, 120),
    str(d.nutriologo, 80), str(d.notas, 400), JSON.stringify(productos),
    productos.filter(p => !p.u).reduce((a, p) => a + p.q, 0), productos.filter(p => !p.u).reduce((a, p) => a + p.g * p.q, 0), totalSrv, str(d.mensaje, 20000),
    cod ? cod.codigo : null, descuento, alertas.length ? [...new Set(alertas)].join('; ').slice(0, 300) : null, huella
  ).run();
  return J({ ok: true });
}

async function admin(req, env, url) {
  const k = url.searchParams.get('k') || '';
  if (!env.ADMIN_KEY || !eq(k, env.ADMIN_KEY)) return new Response('No autorizado', { status: 401 });
  if (req.method === 'POST' && url.pathname === '/admin/codigos') {
    const f = await req.formData();
    const accion = f.get('accion'), code = normCode(f.get('codigo'));
    if (accion === 'guardar') {
      const nut = str(f.get('nutriologo'), 80), pct = Number(f.get('porcentaje'));
      if (code && nut && pct > 0 && pct <= 50) await env.DB.prepare('INSERT INTO codigos (codigo, nutriologo, porcentaje, activo) VALUES (?1, ?2, ?3, 1) ON CONFLICT(codigo) DO UPDATE SET nutriologo = ?2, porcentaje = ?3').bind(code, nut, pct).run();
    } else if (accion === 'activar' && code) {
      await env.DB.prepare('UPDATE codigos SET activo = 1 - activo WHERE codigo = ?1').bind(code).run();
    } else if (accion === 'borrar' && code) {
      await env.DB.prepare('DELETE FROM codigos WHERE codigo = ?1').bind(code).run();
    }
    return Response.redirect(new URL('/admin?k=' + encodeURIComponent(k) + '#codigos', url).toString(), 303);
  }
  const { results } = await env.DB.prepare('SELECT * FROM pedidos ORDER BY id DESC LIMIT 500').all();
  const { results: codigos } = await env.DB.prepare(`SELECT c.*, COUNT(p.id) AS usos, COALESCE(SUM(p.total),0) AS vendido, COALESCE(SUM(p.descuento),0) AS descontado
    FROM codigos c LEFT JOIN pedidos p ON p.codigo = c.codigo GROUP BY c.codigo ORDER BY c.creado DESC`).all();
  if (url.pathname === '/admin/pedidos.csv') {
    const cols = ['id', 'creado', 'nombre', 'whatsapp', 'entrega', 'direccion', 'cuando', 'nutriologo', 'codigo', 'descuento', 'notas', 'productos', 'porciones', 'gramos', 'total'];
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const rows = results.map(r => cols.map(c => cell(c === 'productos' ? JSON.parse(r.productos).map(p => `${p.n}${p.pr ? ' (' + p.pr + ')' : ''}: ${p.u ? p.q + ' ' + p.u : p.q + ' x ' + p.g + ' g'}`).join(' | ') : r[c])).join(','));
    return new Response('\ufeff' + [cols.join(','), ...rows].join('\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="pedidos-altos-origen.csv"', 'cache-control': 'no-store' } });
  }
  const money = v => v == null ? '—' : '$' + Number(v).toLocaleString('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const fecha = s => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const porCliente = {};
  results.forEach(r => { const key = r.whatsapp || r.nombre; (porCliente[key] ||= { n: r.nombre, t: r.whatsapp, c: 0, total: 0, ult: r.creado }); porCliente[key].c++; porCliente[key].total += r.total || 0; });
  const clientes = Object.values(porCliente).sort((a, b) => b.c - a.c);
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Pedidos · Altos Origen</title>
<style>body{margin:0;font:15px system-ui,sans-serif;background:#F4F4F4;color:#24302A}header{background:#2C3B36;color:#fff;padding:16px 18px;position:sticky;top:0}h1{margin:0;font-size:20px}header a{color:#C9A27E;font-size:14px}main{padding:14px;max-width:900px;margin:0 auto}
.k{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}.k div{background:#fff;border-radius:14px;padding:12px 14px;flex:1;min-width:120px}.k b{display:block;font-size:24px}
details{background:#fff;border-radius:14px;margin-bottom:10px;padding:12px 14px}summary{cursor:pointer;font-weight:700;list-style:none}summary small{font-weight:400;color:#6A6F69;display:block}
pre{white-space:pre-wrap;font:13px/1.45 system-ui;background:#F4F1EA;padding:10px;border-radius:10px}a.w{display:inline-block;margin-top:6px;background:#18A058;color:#fff;padding:8px 12px;border-radius:10px;text-decoration:none;font-weight:700}
h2{font-size:16px;margin:18px 0 8px}
form.n{background:#fff;border-radius:14px;padding:14px;display:grid;gap:10px;grid-template-columns:1fr 1fr 90px auto;align-items:end}
form.n label{display:grid;gap:4px;font-size:13px;color:#6A6F69}form.n input{font:16px system-ui;padding:10px;border:1px solid #ddd;border-radius:10px;min-width:0}
@media(max-width:620px){form.n{grid-template-columns:1fr 1fr}}
button{font:600 14px system-ui;border:0;border-radius:10px;padding:10px 14px;cursor:pointer;background:#2C3B36;color:#fff}
button.s{background:#eee;color:#24302A;padding:7px 10px}button.r{background:#fde8e6;color:#B3261E;padding:7px 10px}
.cod{background:#fff;border-radius:14px;padding:12px 14px;margin-top:8px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:space-between}
.cod b{font-size:17px;letter-spacing:.04em}.cod .off{opacity:.5}.cod small{color:#6A6F69;display:block}
.cod form{display:inline}.tag{display:inline-block;background:#E5F6EC;color:#0F7A42;border-radius:999px;padding:2px 8px;font-size:12px;font-weight:700}table{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden;font-size:14px}td,th{padding:8px 10px;border-bottom:1px solid #eee;text-align:left}</style></head><body>
<header><h1>Pedidos Fácil Fit</h1><a href="/admin/pedidos.csv?k=${encodeURIComponent(k)}">Descargar en Excel (CSV)</a></header><main>
<div class="k"><div><b>${results.length}</b>pedidos</div><div><b>${clientes.length}</b>clientes</div><div><b>${money(results.reduce((a, r) => a + (r.total || 0), 0))}</b>total aprox.</div></div>
<h2 id="codigos">Códigos de descuento</h2>
<form class="n" method="post" action="/admin/codigos?k=${encodeURIComponent(k)}"><input type="hidden" name="accion" value="guardar">
<label>Código<input name="codigo" id="ncod" required maxlength="24" placeholder="ANA-7K3Q" style="text-transform:uppercase"></label>
<label>Nutriólogo<input name="nutriologo" required maxlength="80" placeholder="Lic. Ana López"></label>
<label>% desc.<input name="porcentaje" type="number" min="1" max="50" step="0.5" required placeholder="10"></label>
<button>Guardar</button></form>
<p style="margin:6px 2px 0"><button type="button" class="s" onclick="const n=(document.querySelector('[name=nutriologo]').value.normalize('NFD').replace(/[^A-Za-z]/g,'').toUpperCase().slice(0,4)||'NUT'),a='ABCDEFGHJKMNPQRSTUVWXYZ23456789',c=crypto.getRandomValues(new Uint32Array(4));document.getElementById('ncod').value=n+'-'+[...c].map(x=>a[x%a.length]).join('')">Sugerir código difícil de adivinar</button></p>
<p style="font-size:13px;color:#6A6F69;margin:6px 2px 0">Para cambiar el porcentaje o el nutriólogo de un código, vuelve a guardarlo con el mismo código.</p>
${codigos.map(c => `<div class="cod"><div class="${c.activo ? '' : 'off'}"><b>${esc(c.codigo)}</b> <span class="tag">${esc(c.porcentaje)}%</span>${c.activo ? '' : ' <small style="display:inline">(pausado)</small>'}<small>${esc(c.nutriologo)} · ${c.usos} pedido${c.usos === 1 ? '' : 's'} · ${money(c.vendido)} vendido · ${money(c.descontado)} descontado</small></div>
<div><form method="post" action="/admin/codigos?k=${encodeURIComponent(k)}"><input type="hidden" name="accion" value="activar"><input type="hidden" name="codigo" value="${esc(c.codigo)}"><button class="s">${c.activo ? 'Pausar' : 'Activar'}</button></form>
<form method="post" action="/admin/codigos?k=${encodeURIComponent(k)}" onsubmit="return confirm('¿Borrar el código ${esc(c.codigo)}?')"><input type="hidden" name="accion" value="borrar"><input type="hidden" name="codigo" value="${esc(c.codigo)}"><button class="r">Borrar</button></form></div></div>`).join('') || '<p>Aún no hay códigos.</p>'}
<h2>Últimos pedidos</h2>
${results.map(r => `<details><summary>${esc(r.nombre)} · ${money(r.total)}${r.codigo ? ' <span class="tag">' + esc(r.codigo) + '</span>' : ''}${r.alerta ? ' <span class="tag" style="background:#FDE8E6;color:#B3261E">⚠ Revisar</span>' : ''}<small>${esc(fecha(r.creado))} · ${esc(r.cuando || '')}</small></summary>
${r.alerta ? '<p style="color:#B3261E;font-size:14px">⚠ ' + esc(r.alerta) + '. El total mostrado ya está recalculado con tus precios.</p>' : ''}<p>${esc(r.entrega)}${r.direccion ? ' · ' + esc(r.direccion) : ''}${r.nutriologo ? '<br>Nutriólogo: ' + esc(r.nutriologo) : ''}</p><pre>${esc(r.mensaje)}</pre>
${r.whatsapp ? `<a class="w" href="https://wa.me/52${esc(r.whatsapp.replace(/\D/g, '').slice(-10))}" target="_blank" rel="noopener">Escribir a ${esc(r.whatsapp)}</a>` : ''}</details>`).join('') || '<p>Aún no hay pedidos.</p>'}
<h2>Clientes</h2><table><tr><th>Cliente</th><th>Pedidos</th><th>Total</th><th>Último</th></tr>${clientes.map(c => `<tr><td>${esc(c.n)}<br><small>${esc(c.t || '')}</small></td><td>${c.c}</td><td>${money(c.total)}</td><td>${esc(fecha(c.ult))}</td></tr>`).join('')}</table>
</main></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/codigo') {
        if (!(await limitar(env, 'RL_CODIGO', ipDe(req)))) return J({ ok: false, error: 'limite' }, 429);
        const c = await buscarCodigo(env, url.searchParams.get('c'));
        return c ? J({ ok: true, codigo: c.codigo, porcentaje: c.porcentaje, nutriologo: c.nutriologo }) : J({ ok: false }, 404);
      }
      if (url.pathname === '/api/pedido') return req.method === 'POST' ? await guardar(req, env) : J({ ok: false }, 405);
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(req, env, url);
    } catch (e) { return J({ ok: false }, 500); }
    return env.ASSETS.fetch(req);
  }
};
