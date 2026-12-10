import { CROSS_PORT, PORT } from "./env.ts";

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => `<tr><td>${1000 + i}</td><td>Customer ${i}</td><td>${i % 3 ? "paid" : "pending"}</td></tr>`).join("");

const pages: Record<string, string> = {
  "/form.html": page("Form", `<h1>Track order</h1><label>Order ID <input id="oid"></label>
<button onclick="setTimeout(()=>{out.textContent='Status: shipped for '+oid.value},300)">Search</button><p id="out"></p>`),

  "/async.html": page("Async", `<h1>Async</h1>
<button onclick="setTimeout(()=>out.textContent='done quick',300)">Quick</button>
<button onclick="setTimeout(()=>out.textContent='done slow',1500)">Slow</button>
<button onclick="fetch('/delay?ms=800').then(r=>r.json()).then(j=>out.textContent='done fetch '+j.ok)">Fetch</button>
<button onclick="setTimeout(()=>out.textContent='done very slow',6000)">Very slow</button>
<button onclick="out.textContent='';let n=0;const t=setInterval(()=>{out.textContent='step '+(++n);if(n===5){clearInterval(t);out.textContent='done steps'}},250)">Steps</button>
<p id="out"></p>`),

  "/covered.html": page("Covered", `<script>window.clicks=0</script><h1>Checkout</h1>
<button id="pay" onclick="window.clicks++" style="margin:40px">Pay now</button>
<div id="banner" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"><p style="background:#fff;padding:20px">We use cookies <button onclick="this.closest('#banner').remove()">Accept</button></p></div>`),

  "/disabled.html": page("Disabled", `<script>window.clicks=0</script><h1>Submit</h1><button disabled onclick="window.clicks++">Send</button>`),

  "/offscreen.html": page("Offscreen", `<h1>Long page</h1><div style="height:3000px"></div><button onclick="out.textContent='clicked bottom'">Bottom button</button><p id="out"></p>`),

  "/late.html": page("Late", `<h1>Late</h1><div id="slot"></div><p id="out"></p>
<script>setTimeout(()=>{slot.innerHTML='<button onclick="out.textContent=\\'late ok\\'">Go</button>'},1200)</script>`),

  "/iframe.html": page("Frames", `<h1>Frames</h1>
<iframe id="same" src="/inner.html" style="width:400px;height:150px"></iframe>
<iframe id="cross" src="http://127.0.0.1:${CROSS_PORT}/cross.html" style="width:400px;height:150px"></iframe>`),

  "/only-same.html": page("Same", `<iframe src="/inner.html"></iframe>`),
  "/only-cross.html": page("Cross only", `<iframe src="http://127.0.0.1:${CROSS_PORT}/cross.html"></iframe>`),
  "/only-worker.html": page("Worker", `<h1>Worker</h1><script src="/app.js"></script><script>new Worker("/worker.js");fetch("/delay?ms=50")</script>`),
  "/worker-fetch.html": page("Worker fetch", `<h1>Worker fetch</h1><button onclick="const w=new Worker('/fetch-worker.js');w.onmessage=(e)=>out.textContent=e.data">Ask worker</button><p id="out"></p>`),
  "/inner.html": page("Inner", `<label>Coupon <input id="c"></label><button onclick="out.textContent='applied '+c.value">Apply</button><p id="out"></p>`),

  "/cross.html": page("Cross", `<button onclick="out.textContent='cross ok'">Confirm payment</button><p id="out"></p>`),

  "/shadow.html": page("Shadow", `<h1>Shadow</h1><x-card></x-card>
<script>customElements.define('x-card',class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:'open'});
r.innerHTML='<label>Email <input id="e"></label><button>Subscribe</button><p id="o"></p>';
r.querySelector('button').onclick=()=>{r.querySelector('#o').textContent='subscribed '+r.querySelector('#e').value}}})</script>`),

  "/controls.html": page("Controls", `<h1>Shipping</h1>
<label>Country <select id="country"><option>Japan</option><option>Thailand</option><option>Vietnam</option></select></label>
<label><input type="checkbox" id="agree"> Agree to terms</label>
<fieldset><legend>Speed</legend><label><input type="radio" name="s" value="std" checked> Standard</label><label><input type="radio" name="s" value="exp"> Express</label></fieldset>
<button onclick="out.textContent=[country.value,agree.checked,document.querySelector('[name=s]:checked').value].join('|')">Review</button><p id="out"></p>`),

  "/dropdowns.html": page("Dropdowns", `<style>.pop{position:absolute;background:#fff;border:1px solid #ccc;animation:in 150ms ease-out}@keyframes in{from{opacity:0;transform:scale(.95)}}</style><h1>Filters</h1>
<button id="status" role="combobox" aria-label="Status" aria-controls="status-list" aria-expanded="false"><span>Pending</span></button>
<button id="category" role="combobox" aria-label="Category" aria-controls="category-pop" aria-expanded="false" aria-haspopup="dialog"><span>Select category...</span></button>
<button onclick="out.textContent=document.getElementById('status').textContent+'|'+document.getElementById('category').textContent">Review</button><p id="out"></p>
<script>
function dropdown(trigger, id, names, cmdk) {
  let pop = null;
  const close = () => { pop?.remove(); pop = null; trigger.setAttribute("aria-expanded", "false"); };
  const pick = (n) => { const v = trigger.firstChild.textContent; trigger.firstChild.textContent = cmdk && v === n ? "Select category..." : n; close(); };
  trigger.addEventListener("click", () => {
    if (pop) return close();
    pop = document.createElement("div"); pop.className = "pop"; pop.id = id;
    if (cmdk) pop.setAttribute("role", "dialog");
    const list = cmdk ? Object.assign(document.createElement("div"), { innerHTML: '<input cmdk-input role="combobox" aria-expanded="true" aria-controls="cl">' }) : pop;
    const box = document.createElement("div"); box.setAttribute("role", "listbox"); if (cmdk) box.id = "cl";
    for (const [i, n] of names.entries()) { const o = document.createElement("div"); o.setAttribute("role", "option"); o.textContent = n;
      if (cmdk) { o.setAttribute("cmdk-item", ""); o.setAttribute("aria-selected", String(i === 0)); } else o.dataset.state = trigger.textContent === n ? "checked" : "unchecked";
      o.onclick = () => pick(n); box.append(o); }
    if (cmdk) { list.append(box); pop.append(list); } else { pop.setAttribute("role", "listbox"); pop.append(...box.childNodes); }
    trigger.after(pop); trigger.setAttribute("aria-expanded", "true");
  });
}
dropdown(document.getElementById("status"), "status-list", ["Pending", "Paid", "Shipped"], false);
dropdown(document.getElementById("category"), "category-pop", ["Kitchen", "Garden", "Garage"], true);
</script>`),

  "/editor.html": page("Editor", `<h1>Editor</h1><label>Title <input id="t"></label>
<div id="ed" contenteditable="true" role="textbox" aria-label="Body" style="border:1px solid #ccc;min-height:60px"></div>
<button onclick="out.textContent=t.value+' / '+ed.innerText">Preview</button><p id="out"></p>`),

  "/upload.html": page("Upload", `<h1>Upload</h1><label>Attachment <input type="file" id="f"></label>
<p id="out"></p><script>f.onchange=()=>{out.textContent=f.files[0].name+' '+f.files[0].size}</script>`),

  "/download.html": page("Download", `<h1>Export</h1><a href="/export.csv">Export CSV</a>`),

  "/popup.html": page("Popup", `<h1>Docs</h1><a href="/target.html" target="_blank">Open guide</a>`),
  "/target.html": page("Guide", `<h1>Guide opened</h1>`),

  "/dialogs.html": page("Dialogs", `<h1>Danger</h1>
<button onclick="out.textContent=confirm('Delete everything?')?'deleted':'kept'">Delete</button>
<button onclick="out.textContent='hello '+prompt('Your name?')">Name</button><p id="out"></p>`),

  "/spa.html": page("SPA", `<nav><a href="/spa/home" data-r>Home</a> <a href="/spa/settings" data-r>Settings</a></nav><main id="m"><h1>Home</h1></main>
<script>document.querySelectorAll('[data-r]').forEach(a=>a.onclick=e=>{e.preventDefault();history.pushState({},'',a.href);
m.innerHTML=a.textContent==='Settings'?'<h1>Settings</h1><label>Display name <input id=n></label><button onclick="o.textContent=\\'saved \\'+n.value">Save</button><p id=o></p>':'<h1>Home</h1>'})</script>`),

  "/rerender.html": page("Rerender", `<h1>Items</h1><button id="rr">Refresh list</button><ul id="l"></ul><p id="out"></p>
<script>function draw(){l.innerHTML=['Alpha','Beta','Gamma'].map(x=>'<li><button>'+x+'</button></li>').join('');l.querySelectorAll('button').forEach(b=>b.onclick=()=>out.textContent='picked '+b.textContent)}draw();rr.onclick=draw</script>`),

  "/hover.html": page("Hover", `<style>#menu ul{display:none}#menu:hover ul{display:block}</style><h1>Menu</h1>
<div id="menu"><button>Account</button><ul><li><a href="#" onclick="out.textContent='billing open';return false">Billing</a></li></ul></div><p id="out"></p>`),

  "/dnd.html": page("DnD", `<h1>Board</h1><div style="display:flex;gap:40px">
<div id="todo" style="width:150px;height:150px;border:1px solid"><div id="card" draggable="true" style="background:#eee">Card A</div></div>
<div id="done" style="width:150px;height:150px;border:1px solid">Done</div></div><p id="out"></p>
<script>card.ondragstart=e=>e.dataTransfer.setData('text','card');done.ondragover=e=>e.preventDefault();done.ondrop=e=>{e.preventDefault();done.appendChild(card);out.textContent='moved'}</script>`),

  "/keyboard.html": page("Keyboard", `<h1>Search</h1><form onsubmit="event.preventDefault();out.textContent='searched '+q.value"><label>Query <input id="q"></label></form><p id="out"></p>`),

  "/infinite.html": page("Feed", `<h1>Feed</h1><ul id="l"></ul><div id="s" style="height:10px"></div>
<script>let n=0;function more(){for(let i=0;i<20;i++){const li=document.createElement('li');li.style.height='40px';li.textContent='Item '+(++n);l.appendChild(li)}}more();
new IntersectionObserver(e=>{if(e[0].isIntersecting&&n<100)setTimeout(more,200)}).observe(s)</script>`),

  "/huge.html": page("Huge", `<h1>Orders</h1><table><thead><tr><th>ID</th><th>Name</th><th>Status</th></tr></thead><tbody>${rows(5000)}</tbody></table>`),

  "/table.html": page("Orders", `<h1>Orders</h1><button onclick="const r=document.createElement('tr');r.innerHTML='<td>1500</td><td>New customer</td><td>pending</td>';document.querySelector('tbody').prepend(r)">Add row</button>
<table><thead><tr><th>ID</th><th>Name</th><th>Status</th></tr></thead><tbody>${rows(500)}</tbody></table>`),

  "/thai.html": page("ภาษาไทย", `<h1>ข้อมูลการสั่งซื้อ</h1>${Array.from({ length: 40 }, (_, i) => `<p>คำสั่งซื้อที่ ${i + 1} ของคุณสมชาย ใจดี จัดส่งแล้วไปยังกรุงเทพมหานคร สถานะ: กำลังจัดส่ง</p>`).join("")}<button>ยืนยันการรับสินค้า</button>`),

  "/ambiguous.html": page("Ambiguous", `<h1>Files</h1><ul><li>report.pdf <button>Delete</button></li><li>photo.jpg <button>Delete</button></li></ul>`),

  "/errors.html": page("Errors", `<h1>Broken</h1><script>console.error('boom: widget failed');fetch('/fail').catch(()=>{});setTimeout(()=>{throw new Error('uncaught kaboom')},50)</script>`),

  "/modal.html": page("Modal", `<h1>Profile</h1><button onclick="dlg.showModal()">Edit profile</button>
<dialog id="dlg"><form method="dialog"><label>Nickname <input id="nick"></label><button value="ok">Save</button></form></dialog><p id="out"></p>
<script>dlg.onclose=()=>out.textContent='nick '+nick.value</script>`),

  "/wedge.html": page("Wedge", `<h1>Wedge</h1><button onclick="const t=Date.now();while(Date.now()-t<20000){}">Freeze</button>`),

  "/responsive.html": page("Responsive", `<meta name="viewport" content="width=device-width"><h1>Pricing</h1><div style="width:600px;background:#eee">Wide banner 600px</div><p id="w"></p><script>w.textContent='screen '+screen.width+' inner '+innerWidth</script>`),
};

const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const html = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });

function handle(req: Request): Response | Promise<Response> {
  const u = new URL(req.url);
  if (u.pathname === "/delay") return Bun.sleep(Number(u.searchParams.get("ms") ?? 500)).then(() => json({ ok: true }));
  if (u.pathname === "/fetch-worker.js") return new Response('fetch("/delay?ms=800").then((r) => r.json()).then((j) => postMessage("worker " + j.ok));', { headers: { "content-type": "text/javascript" } });
  if (u.pathname === "/worker.js" || u.pathname === "/app.js") return new Response("self.ticks = 0;", { headers: { "content-type": "text/javascript" } });
  if (u.pathname === "/fail") return new Response("nope", { status: 500 });
  if (u.pathname === "/slow.html") return Bun.sleep(3000).then(() => html(page("Slow", "<h1>Slow page loaded</h1>")));
  if (u.pathname === "/redirect") return Response.redirect("/redirect2", 302);
  if (u.pathname === "/redirect2") return Response.redirect("/target.html", 302);
  if (u.pathname === "/export.csv") return new Response("id,name\n1,Somchai\n2,Malee\n", { headers: { "content-type": "text/csv", "content-disposition": 'attachment; filename="export.csv"' } });
  if (u.pathname.startsWith("/spa/")) return html(pages["/spa.html"]!);
  const p = pages[u.pathname];
  return p ? html(p) : new Response("not found", { status: 404 });
}

Bun.serve({ port: PORT, hostname: "localhost", fetch: handle });
Bun.serve({ port: CROSS_PORT, hostname: "127.0.0.1", fetch: handle });
console.log(`fixtures on http://localhost:${PORT} and http://127.0.0.1:${CROSS_PORT}`);
