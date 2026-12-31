#!/usr/bin/env node
/**
 * One-command README screenshot updater (Windows).
 *
 * Produces 4 clean feature screenshots into docs/screenshots/:
 *   - vault-hosts.png      (Vault / host management with fictional groups)
 *   - ai-workbench.png     (AI Workbench: 4 modes + Agent model mapping)
 *   - ai-monitor.png       (AI Monitor: multi-task list + conversation detail)
 *   - model-providers.png  (Settings → AI → Model providers, fake keys only)
 *
 * Privacy & safety guarantees:
 * - Runs against a TEMPORARY isolated Electron userData (never the user's dev/prod profile).
 * - Injects ONLY fictional hosts (RFC 5737 documentation-only IPs 192.0.2.x / 198.51.100.x /
 *   203.0.113.x), fictional usernames (researcher / labuser / sim), fake API keys and generic chats.
 * - Restored terminal sessions are strictly status="disconnected" and never dial out.
 * - NEVER captures Settings → AI → Agent tab (that page reveals real local CLI executable paths).
 * - Uses Win32 PrintWindow via Python ctypes for capture (avoids CDP screenshot timeouts),
 *   then resizes to 1440px width with Pillow. Requires Python with Pillow.
 *
 * Usage:
 *   node scripts/update-readme-screenshots.cjs [outputDir]   # default: docs/screenshots
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const OUT_DIR = path.resolve(process.argv[2] || path.join(root, 'docs/screenshots'));
const VITE_PORT = 5174;
const CDP_PORT = 9876;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, agent: false }, (r) => {
      let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

const PY_HELPER = `
import sys, time, ctypes
from ctypes import wintypes
from PIL import Image

try: ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception: pass

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
user32.GetDC.restype = wintypes.HDC
user32.GetDC.argtypes = [wintypes.HWND]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
gdi32.GetDIBits.argtypes = [wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT, ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT]
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteDC.argtypes = [wintypes.HDC]

candidates = []
CB = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
@CB
def cb(h, l):
    if user32.IsWindowVisible(h):
        b = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(h, b, 256)
        if b.value and not b.value.startswith("DevTools"):
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(h, ctypes.byref(pid))
            hp = kernel32.OpenProcess(0x1000, False, pid.value)
            if hp:
                pb = ctypes.create_unicode_buffer(512); sz = wintypes.DWORD(512)
                ok = kernel32.QueryFullProcessImageNameW(hp, 0, pb, ctypes.byref(sz))
                kernel32.CloseHandle(hp)
                if ok and "netcatty-main" in pb.value.lower() and "electron.exe" in pb.value.lower():
                    candidates.append(h)
    return True
user32.EnumWindows(cb, 0)
for h in candidates: user32.ShowWindow(h, 9)
time.sleep(0.3)
def area(h):
    r = wintypes.RECT(); user32.GetWindowRect(h, ctypes.byref(r)); return (r.right-r.left)*(r.bottom-r.top)
hwnd = max(candidates, key=area)
user32.SetWindowPos(hwnd, 0, 30, 30, 2160, 1350, 0)
time.sleep(0.6)

# Reset viewport emulation to match actual window size via Resize event
rect = wintypes.RECT(); user32.GetWindowRect(hwnd, ctypes.byref(rect))
w, h = rect.right - rect.left, rect.bottom - rect.top
hdc_s = user32.GetDC(0); hdc_m = gdi32.CreateCompatibleDC(hdc_s); hbm = gdi32.CreateCompatibleBitmap(hdc_s, w, h)
gdi32.SelectObject(hdc_m, hbm)
user32.PrintWindow(hwnd, hdc_m, 2)

class BIH(ctypes.Structure):
    _fields_ = [("s", wintypes.DWORD), ("w", wintypes.LONG), ("h", wintypes.LONG), ("pl", wintypes.WORD), ("bc", wintypes.WORD), ("c", wintypes.DWORD), ("si", wintypes.DWORD), ("x", wintypes.LONG), ("y", wintypes.LONG), ("u", wintypes.DWORD), ("i", wintypes.DWORD)]
class BI(ctypes.Structure):
    _fields_ = [("bh", BIH), ("col", wintypes.DWORD * 3)]
bmi = BI(); bmi.bh.s = ctypes.sizeof(BIH); bmi.bh.w = w; bmi.bh.h = -h; bmi.bh.pl = 1; bmi.bh.bc = 32
buf = (ctypes.c_byte * (w*h*4))()
gdi32.GetDIBits(hdc_m, hbm, 0, h, buf, ctypes.byref(bmi), 0)
gdi32.DeleteObject(hbm); gdi32.DeleteDC(hdc_m)
img = Image.frombuffer("RGBA", (w, h), bytes(buf), "raw", "BGRA", 0, 1).convert("RGB")
pt = wintypes.POINT(0, 0); user32.ClientToScreen(hwnd, ctypes.byref(pt))
cr = wintypes.RECT(); user32.GetClientRect(hwnd, ctypes.byref(cr))
ox, oy = max(0, pt.x - rect.left), max(0, pt.y - rect.top)
img = img.crop((ox, oy, min(w, ox + cr.right), min(h, oy + cr.bottom)))
nw = 1440; nh = round(img.size[1] * nw / img.size[0])
img.resize((nw, nh), Image.Resampling.LANCZOS).save(sys.argv[1], optimize=True)
print("CAPTURED", sys.argv[1])
`;

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netcatty-readme-shots-'));
  const profileDir = path.join(tempDir, 'profile');
  const pyPath = path.join(tempDir, 'cap.py');
  fs.writeFileSync(pyPath, PY_HELPER);

  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.NODE_OPTIONS;
  cleanEnv.VITE_DEV_SERVER_URL = `http://localhost:${VITE_PORT}`;

  const viteProc = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(VITE_PORT)], { cwd: root, env: cleanEnv, stdio: 'ignore' });
  let electronProc = null;
  let ws = null;

  const cleanup = async () => {
    try { if (ws) ws.close(); } catch {}
    if (electronProc && electronProc.exitCode === null) {
      try {
        const ver = await httpGet(CDP_PORT, '/json/version');
        const WebSocket = require('ws');
        const bws = new WebSocket(ver.webSocketDebuggerUrl);
        await new Promise((r) => { bws.once('open', r); setTimeout(r, 800); });
        bws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
        await sleep(1800);
        try { bws.close(); } catch {}
      } catch {}
      try { process.kill(electronProc.pid); } catch {}
    }
    try { viteProc.kill(); } catch {}
    await sleep(800);
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  };

  try {
    // Wait for Vite
    for (let i = 0; i < 60; i++) {
      try { await httpGet(VITE_PORT, '/'); break; } catch { await sleep(1000); }
    }
    electronProc = spawn(path.join(root, 'node_modules/electron/dist/electron.exe'), [
      '.', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
      '--no-proxy-server', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ], { cwd: root, env: cleanEnv, stdio: 'ignore' });

    let page = null;
    for (let i = 0; i < 60; i++) {
      try {
        const list = await httpGet(CDP_PORT, '/json/list');
        page = list.find((t) => t.type === 'page' && t.url.includes(`localhost:${VITE_PORT}`));
        if (page) break;
      } catch {}
      await sleep(1500);
    }
    if (!page) throw new Error('Isolated Electron CDP not ready');

    const WebSocket = require('ws');
    ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((r) => ws.once('open', r));
    let id = 0; const pending = new Map();
    ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id; pending.set(mid, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evalJS = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
    await send('Runtime.enable');
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      if (await evalJS(`document.getElementById('root')?.innerHTML.length > 8000`).catch(() => false)) break;
    }
    await sleep(2000);

    // Close DevTools if auto-opened
    const tlist = await httpGet(CDP_PORT, '/json/list');
    for (const t of tlist) if (t.url.startsWith('devtools://')) {
      await new Promise((res) => http.get({ host: '127.0.0.1', port: CDP_PORT, path: '/json/close/' + t.id }, (r) => { r.resume(); r.on('end', res); }));
    }

    // Inject fictional demo data
    const now = Date.now();
    const hosts = [
      { id: 'demo-host-1', label: 'gpu-train-01', hostname: '192.0.2.10', port: 22, username: 'researcher', group: 'Robot-Lab', tags: ['gpu', 'training'], os: 'linux', protocol: 'ssh', createdAt: now - 600000 },
      { id: 'demo-host-2', label: 'gpu-train-02', hostname: '192.0.2.11', port: 22, username: 'researcher', group: 'Robot-Lab', tags: ['gpu', 'vla'], os: 'linux', protocol: 'ssh', createdAt: now - 500000 },
      { id: 'demo-host-3', label: 'vision-node-01', hostname: '198.51.100.14', port: 22, username: 'labuser', group: 'Robot-Lab', tags: ['inference'], os: 'linux', protocol: 'ssh', createdAt: now - 400000 },
      { id: 'demo-host-4', label: 'arm-controller', hostname: '203.0.113.21', port: 2222, username: 'robot', group: 'Robot-Lab', tags: ['robot', 'realtime'], os: 'linux', protocol: 'ssh', createdAt: now - 300000 },
      { id: 'demo-host-5', label: 'sim-worker-01', hostname: '192.0.2.40', port: 22, username: 'sim', group: 'Simulation', tags: ['mujoco'], os: 'linux', protocol: 'ssh', createdAt: now - 200000 },
      { id: 'demo-host-6', label: 'sim-worker-02', hostname: '192.0.2.41', port: 22, username: 'sim', group: 'Simulation', tags: ['isaac-sim'], os: 'linux', protocol: 'ssh', createdAt: now - 100000 },
    ];
    const ts = [
      { id: 'demo-term-1', hostId: 'demo-host-1', hostLabel: 'gpu-train-01', hostname: '192.0.2.10', username: 'researcher', protocol: 'ssh', status: 'disconnected', type: 'ssh' },
      { id: 'demo-term-2', hostId: 'demo-host-2', hostLabel: 'gpu-train-02', hostname: '192.0.2.11', username: 'researcher', protocol: 'ssh', status: 'disconnected', type: 'ssh' },
      { id: 'demo-term-3', hostId: 'demo-host-5', hostLabel: 'sim-worker-01', hostname: '192.0.2.40', username: 'sim', protocol: 'ssh', status: 'disconnected', type: 'ssh' },
    ];
    const reply1 = [
      '已完成策略控制回路的采样与延迟核查，关键结论如下：', '', '**实验指标核对**',
      '- 控制周期均值：$\\Delta t = \\frac{1}{f_{\\text{ctrl}}} = 16.7\\,\\text{ms}$（60 Hz 标称频率）',
      '- 轨迹积分误差随步长收敛：$E(\\Delta t) \\approx O(\\Delta t^2)$，当前端到端误差降低约 **23%**',
      '- 仿真基准测试：**24 passed**，无新增告警', '', '**下一步建议**：',
      '1. 对比 30 Hz 与 60 Hz 的跟踪误差', '2. 扩展多臂协同场景跑 100 轮回归', '3. 导出误差对比图与实验报告',
    ].join('\n');
    const sessions = [
      { id: 'demo-ai-session-1', title: '操作策略收敛与控制频率验证', agentId: 'catty', scope: { type: 'terminal', targetId: 'demo-term-1', hostIds: ['demo-host-1'] }, messages: [{ id: 'demo-m1', role: 'user', content: '帮我核对控制频率与步长误差的关系，并跑一遍仿真回归测试，给出下一步实验建议。', timestamp: now - 360000 }, { id: 'demo-m2', role: 'assistant', content: reply1, timestamp: now - 350000 }], createdAt: now - 360000, updatedAt: now - 350000 },
      { id: 'demo-ai-session-2', title: '仿真环境并行采样吞吐优化', agentId: 'discovered_codex', scope: { type: 'terminal', targetId: 'demo-term-2', hostIds: ['demo-host-2'] }, messages: [{ id: 'demo-m3', role: 'user', content: '检查并行 worker 的批次调度瓶颈。', timestamp: now - 180000 }, { id: 'demo-m4', role: 'assistant', content: '已将采样批次改为动态分桶，GPU 利用率提升到 88%。', timestamp: now - 170000 }], createdAt: now - 180000, updatedAt: now - 170000 },
      { id: 'demo-ai-session-3', title: '抓取成功率基线对比报告', agentId: 'discovered_claude', scope: { type: 'terminal', targetId: 'demo-term-3', hostIds: ['demo-host-5'] }, messages: [{ id: 'demo-m5', role: 'user', content: '汇总本周三个基线算法的成功率对比。', timestamp: now - 60000 }, { id: 'demo-m6', role: 'assistant', content: '三个基线在标准测试集上的成功率分别为 72.4%、76.8%、81.3%。', timestamp: now - 50000 }], createdAt: now - 60000, updatedAt: now - 50000 },
    ];
    const agents = [
      { id: 'discovered_codex', name: 'Codex CLI', command: 'codex', sdkBackend: 'codex', icon: 'codex', enabled: true, available: true, catalogOnly: false, tags: [] },
      { id: 'discovered_claude', name: 'Claude Code', command: 'claude', sdkBackend: 'claude', icon: 'claude', enabled: true, available: true, catalogOnly: false, tags: [] },
      { id: 'discovered_kimi', name: 'Kimi CLI', command: 'kimi', sdkBackend: 'kimi', icon: 'kimi', enabled: true, available: true, catalogOnly: false, tags: [] },
    ];
    const providers = [
      { id: 'demo-provider-openai', providerId: 'openai', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', defaultModel: 'gpt-4o', apiKey: 'sk-demo-1234567890abcdef', enabled: true, models: ['gpt-4o', 'gpt-4o-mini'] },
      { id: 'demo-provider-deepseek', providerId: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com', defaultModel: 'deepseek-chat', apiKey: 'sk-demo-1234567890abcdef', enabled: true, models: ['deepseek-chat', 'deepseek-reasoner'] },
    ];
    const restore = { version: 1, sessions: ts, workspaces: [], tabOrder: ts.map((s) => s.id), activeTabId: 'vault' };
    const meta = { 'demo-ai-session-1': { workDir: '/home/researcher/projects/embodied-control' }, 'demo-ai-session-2': { workDir: '/home/researcher/projects/embodied-control' }, 'demo-ai-session-3': { workDir: '/home/researcher/projects/maniskill-bench' } };

    const setItem = (k, raw) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(raw)});`;
    const seedBase = (provJson) => `${setItem('netcatty_ui_language_v1', JSON.stringify('zh-CN'))}
      ${setItem('netcatty_hosts_v1', JSON.stringify(hosts))}
      ${setItem('netcatty_groups_v1', JSON.stringify(['Robot-Lab', 'Simulation']))}
      ${setItem('netcatty_ai_external_agents_v1', JSON.stringify(agents))}
      ${setItem('netcatty_ai_providers_v1', provJson)}
      ${setItem('netcatty_ai_sessions_v1', JSON.stringify(sessions))}
      ${setItem('netcatty_ai_agent_model_map_v1', JSON.stringify({ catty: 'deepseek-chat', discovered_codex: 'gpt-4o', discovered_claude: 'deepseek-chat', discovered_kimi: 'kimi-k2' }))}
      ${setItem('netcatty_ai_active_model_v1', JSON.stringify('deepseek-chat'))}
      localStorage.setItem('netcatty_restore_previous_session_v1', 'true');
      ${setItem('netcatty_session_restore_v1', JSON.stringify(restore))}
      ${setItem('netcatty.aiWorkbench.sessionMeta', JSON.stringify(meta))}
      ${setItem('netcatty.aiWorkbench.panelCollapsed', 'true')}`;

    const reloadAndWait = async () => {
      await send('Page.reload', { ignoreCache: false });
      for (let i = 0; i < 30; i++) {
        await sleep(1000);
        if (await evalJS(`document.getElementById('root')?.innerHTML.length > 8000`).catch(() => false)) break;
      }
      await sleep(2000);
    };
    const clickAt = async (x, y) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const clickSel = async (sel) => {
      const r = await evalJS(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left+b.width/2, y: b.top+b.height/2 }; })()`);
      if (r) await clickAt(r.x, r.y);
    };
    const cleanUI = () => evalJS(`(() => {
      const all = Array.from(document.querySelectorAll('*')).filter(el => (el.textContent || '').trim() === '取消' && el.children.length === 0);
      for (const el of all) { const r = el.getBoundingClientRect(); if (r.left < 300 && r.top > 200) { let box = el; for (let i=0;i<5 && box.parentElement;i++) box = box.parentElement; box.style.display = 'none'; } }
      document.querySelectorAll('div, li').forEach(el => { if (el.children.length < 8 && /Connection timed out|连接错误/.test(el.textContent||'') && el.getBoundingClientRect().left > 700) { (el.closest('li')||el.parentElement||el).remove(); } });
      return true;
    })()`);

    await evalJS(seedBase('[]'));
    await reloadAndWait();

    // 1. Vault hosts
    await clickSel('[data-tab-id="vault"][data-tab-type="root"]');
    await sleep(2000);
    await cleanUI();
    execFileSync('python', [pyPath, path.join(OUT_DIR, 'vault-hosts.png')], { stdio: 'inherit' });

    // 2. AI workbench
    await clickSel('[data-tab-id="ai-workbench"][data-tab-type="root"]');
    await sleep(2500);
    await cleanUI();
    execFileSync('python', [pyPath, path.join(OUT_DIR, 'ai-workbench.png')], { stdio: 'inherit' });

    // 3. AI Monitor — click session 1 card (3rd card on the left)
    await clickSel('[data-tab-id="ai-monitor"][data-tab-type="root"]');
    await sleep(2500);
    await evalJS(`(() => {
      const leaves = Array.from(document.querySelectorAll('*')).filter(e => e.children.length === 0 && (e.textContent || '').trim() === '操作策略收敛与控制频率验证');
      const vis = leaves.map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.left < 500);
      vis.sort((a,b) => a.left - b.left);
      if (vis.length) { window.__mr = { x: vis[0].left + 40, y: vis[0].top + vis[0].height/2 }; return true; } return false;
    })()`).then(async (ok) => { if (ok) { const p = await evalJS('window.__mr'); await clickAt(p.x, p.y); } });
    await sleep(2500);
    await cleanUI();
    execFileSync('python', [pyPath, path.join(OUT_DIR, 'ai-monitor.png')], { stdio: 'inherit' });

    // 4. Model providers settings
    await evalJS(setItem('netcatty_ai_providers_v1', JSON.stringify(providers)));
    await reloadAndWait();
    await clickSel('[data-settings-gear="true"]');
    await sleep(2000);
    await evalJS(`(() => {
      const s = Array.from(document.querySelectorAll('span')).find(el => (el.textContent || '').trim() === 'AI' && el.className.includes('truncate'));
      if (s) { const r = s.getBoundingClientRect(); window.__ai = { x: r.left + r.width/2, y: r.top + r.height/2 }; return true; } return false;
    })()`).then(async (ok) => { if (ok) { const p = await evalJS('window.__ai'); await clickAt(p.x, p.y); } });
    await sleep(2500);
    await cleanUI();
    execFileSync('python', [pyPath, path.join(OUT_DIR, 'model-providers.png')], { stdio: 'inherit' });

    console.log('DONE: 4 README screenshots written to', OUT_DIR);
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
