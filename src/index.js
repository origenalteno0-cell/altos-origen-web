// Altos Origen: sitio estático + registro de pedidos Fácil Fit en D1 + panel /admin
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function eq(a, b) {
  const x = new TextEncoder().encode(a || ''), y = new TextEncoder().encode(b || '');
  if (x.length !== y.length) return false;
  let r = 0; for (let i = 0; i < x.length; i++) r |= x[i] ^ y[i]; return r === 0;
}

async function guardar(req, env) {
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) return J({ ok: false }, 403);
  const raw = await req.text();
  if (raw.length > 20000) return J({ ok: false }, 413);
  let d; try { d = JSON.parse(raw); } catch { return J({ ok: false }, 400); }
  if (d.acepta !== true) return J({ ok: false, error: 'aviso' }, 400);
  const nombre = str(d.nombre, 80);
  const productos = Array.isArray(d.productos) ? d.productos.slice(0, 60).map(p => ({
    n: str(p?.n, 80), pr: str(p?.pr, 30), g: num(p?.g), q: num(p?.q), u: str(p?.u, 20), sub: num(p?.sub)
  })).filter(p => p.n) : [];
  if (!nombre || !productos.length) return J({ ok: false }, 400);
  await env.DB.prepare(`INSERT INTO pedidos (nombre, whatsapp, entrega, direccion, cuando, nutriologo, notas, productos, porciones, gramos, total, mensaje)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`).bind(
    nombre, str(d.whatsapp, 20), str(d.entrega, 60), str(d.direccion, 200), str(d.cuando, 120),
    str(d.nutriologo, 80), str(d.notas, 400), JSON.stringify(productos),
    num(d.porciones), num(d.gramos), num(d.total), str(d.mensaje, 6000)
  ).run();
  return J({ ok: true });
}

async function admin(req, env, url) {
  const k = url.searchParams.get('k') || '';
  if (!env.ADMIN_KEY || !eq(k, env.ADMIN_KEY)) return new Response('No autorizado', { status: 401 });
  const { results } = await env.DB.prepare('SELECT * FROM pedidos ORDER BY id DESC LIMIT 500').all();
  if (url.pathname === '/admin/pedidos.csv') {
    const cols = ['id', 'creado', 'nombre', 'whatsapp', 'entrega', 'direccion', 'cuando', 'nutriologo', 'notas', 'productos', 'porciones', 'gramos', 'total'];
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
h2{font-size:16px;margin:18px 0 8px}table{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden;font-size:14px}td,th{padding:8px 10px;border-bottom:1px solid #eee;text-align:left}</style></head><body>
<header><h1>Pedidos Fácil Fit</h1><a href="/admin/pedidos.csv?k=${encodeURIComponent(k)}">Descargar en Excel (CSV)</a></header><main>
<div class="k"><div><b>${results.length}</b>pedidos</div><div><b>${clientes.length}</b>clientes</div><div><b>${money(results.reduce((a, r) => a + (r.total || 0), 0))}</b>total aprox.</div></div>
<h2>Últimos pedidos</h2>
${results.map(r => `<details><summary>${esc(r.nombre)} · ${money(r.total)}<small>${esc(fecha(r.creado))} · ${esc(r.cuando || '')}</small></summary>
<p>${esc(r.entrega)}${r.direccion ? ' · ' + esc(r.direccion) : ''}${r.nutriologo ? '<br>Nutriólogo: ' + esc(r.nutriologo) : ''}</p><pre>${esc(r.mensaje)}</pre>
${r.whatsapp ? `<a class="w" href="https://wa.me/52${esc(r.whatsapp.replace(/\D/g, '').slice(-10))}" target="_blank" rel="noopener">Escribir a ${esc(r.whatsapp)}</a>` : ''}</details>`).join('') || '<p>Aún no hay pedidos.</p>'}
<h2>Clientes</h2><table><tr><th>Cliente</th><th>Pedidos</th><th>Total</th><th>Último</th></tr>${clientes.map(c => `<tr><td>${esc(c.n)}<br><small>${esc(c.t || '')}</small></td><td>${c.c}</td><td>${money(c.total)}</td><td>${esc(fecha(c.ult))}</td></tr>`).join('')}</table>
</main></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/pedido') return req.method === 'POST' ? await guardar(req, env) : J({ ok: false }, 405);
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(req, env, url);
    } catch (e) { return J({ ok: false }, 500); }
    return env.ASSETS.fetch(req);
  }
};
