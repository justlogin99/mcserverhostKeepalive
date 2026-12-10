/**
 * Pathfinder PRO 精简版（原版 UI 风格）
 * 逻辑：无 pathfinder / 无应用中心 / 无翼龙
 * 保留原版重连 + 内存优化 + 简单走动跳跃
 */
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const os = require('os');
const mineflayer = require('mineflayer');
const express = require('express');

process.on('uncaughtException', (err) => console.error('uncaughtException:', err));
process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

const app = express();
const activeBots = new Map();
const CONFIG_FILE = path.join(__dirname, 'bots_config.json');

app.use(express.json());

// ==================== 内存监控（已修复 cgroup） ====================
function getMemoryStatus() {
    const used = process.memoryUsage().rss;
    let total = os.totalmem();

    try {
        if (fsSync.existsSync('/sys/fs/cgroup/memory.max')) {
            const limit = fsSync.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
            if (limit !== 'max') total = parseInt(limit);
        } else if (fsSync.existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')) {
            const limit = parseInt(fsSync.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim());
            if (limit < 9223372036854771712) total = limit;
        }
    } catch (e) {}

    if (process.env.SERVER_MEMORY) {
        total = parseInt(process.env.SERVER_MEMORY) * 1024 * 1024;
    }

    const percent = ((used / total) * 100).toFixed(1);
    return {
        used: (used / 1024 / 1024).toFixed(1),
        total: (total / 1024 / 1024).toFixed(0),
        percent
    };
}

setInterval(() => {
    const status = getMemoryStatus();
    if (parseFloat(status.percent) >= 85) {
        activeBots.forEach(bot => {
            if (bot.logs) bot.logs = bot.logs.slice(0, 10);
        });
        console.log(`⚠️ 内存占用 ${status.percent}%，已清理日志`);
    }
}, 30000);

// ==================== Bot 核心逻辑 ====================
async function saveBotsConfig() {
    try {
        const config = Array.from(activeBots.values()).map(b => ({
            host: b.targetHost,
            port: b.targetPort,
            username: b.username,
            settings: b.settings,
            logs: (b.logs || []).slice(0, 20)
        }));
        await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2));
    } catch (err) {}
}

async function createSmartBot(id, host, port, username, existingLogs = [], settings = null) {
    let finalHost = (host || '').trim();
    let finalPort = parseInt(port) || 25565;
    if (finalHost.includes(':')) {
        const parts = finalHost.split(':');
        finalHost = parts[0];
        finalPort = parseInt(parts[1]) || 25565;
    }

    const defaultSettings = { walk: true, jump: true, chat: false };

    const botMeta = {
        id,
        username,
        targetHost: finalHost,
        targetPort: finalPort,
        status: '连接中',
        logs: Array.isArray(existingLogs) ? existingLogs.slice(0, 30) : [],
        settings: settings || defaultSettings,
        instance: null,
        afkTimer: null,
        isRepairing: false
    };
    activeBots.set(id, botMeta);

    const pushLog = (msg, colorClass = '') => {
        const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        botMeta.logs.unshift({ time, msg, color: colorClass });
        if (botMeta.logs.length > 30) botMeta.logs = botMeta.logs.slice(0, 30);
    };
    botMeta.pushLog = pushLog;

    try {
        const bot = mineflayer.createBot({
            host: finalHost,
            port: finalPort,
            username,
            auth: 'offline',
            hideErrors: true,
            connectTimeout: 20000
        });

        botMeta.instance = bot;

        bot.once('spawn', () => {
            botMeta.status = '在线';
            bot.settings.viewDistance = 'tiny';
            pushLog('✅ 成功进入服务器', 'text-emerald-400 font-bold');

            setTimeout(() => {
                if (bot.entity) bot.chat('大家好呀~');
            }, 2000);

            if (botMeta.afkTimer) clearInterval(botMeta.afkTimer);

            botMeta.afkTimer = setInterval(() => {
                if (!bot.entity) return;

                if (botMeta.settings.jump && Math.random() > 0.7) {
                    bot.setControlState('jump', true);
                    setTimeout(() => {
                        if (bot.entity) bot.setControlState('jump', false);
                    }, 400);
                }

                if (botMeta.settings.walk && Math.random() > 0.75) {
                    const dirs = ['forward', 'back', 'left', 'right'];
                    const dir = dirs[Math.floor(Math.random() * dirs.length)];
                    bot.setControlState(dir, true);
                    setTimeout(() => {
                        if (bot.entity) bot.setControlState(dir, false);
                    }, 600 + Math.random() * 800);
                }

                if (botMeta.settings.chat && Math.random() > 0.92) {
                    const msgs = ['有人吗', '2333', '挂机中', 'emm', '好无聊啊'];
                    bot.chat(msgs[Math.floor(Math.random() * msgs.length)]);
                }
            }, 8000);
        });

        bot.once('end', () => attemptRepair(id, botMeta, '断开'));
        bot.on('error', (e) => attemptRepair(id, botMeta, e.code || 'ERR'));

    } catch (err) {
        attemptRepair(id, botMeta, '创建失败');
    }
}

function attemptRepair(id, botMeta, reason) {
    if (!activeBots.has(id) || botMeta.isRepairing) return;
    botMeta.isRepairing = true;
    botMeta.status = '重连中';
    if (botMeta.pushLog) botMeta.pushLog(`⚠️ 断开 (${reason})，10秒后重连`, 'text-yellow-400');

    if (botMeta.instance) {
        try {
            botMeta.instance.removeAllListeners();
            botMeta.instance.end();
        } catch (e) {}
        botMeta.instance = null;
    }
    if (botMeta.afkTimer) clearInterval(botMeta.afkTimer);

    setTimeout(() => {
        if (!activeBots.has(id)) return;
        botMeta.isRepairing = false;
        createSmartBot(id, botMeta.targetHost, botMeta.targetPort, botMeta.username, botMeta.logs, botMeta.settings);
    }, 10000);
}

// ==================== API ====================
app.get('/api/system/status', (req, res) => res.json(getMemoryStatus()));

app.get('/api/bots', (req, res) => {
    res.json({
        bots: Array.from(activeBots.values()).map(b => ({
            id: b.id,
            username: b.username,
            host: b.targetHost,
            port: b.targetPort,
            status: b.status,
            logs: b.logs,
            settings: b.settings
        }))
    });
});

app.post('/api/bots', (req, res) => {
    const id = 'bot_' + Math.random().toString(36).substr(2, 7);
    createSmartBot(id, req.body.host, 25565, req.body.username);
    res.json({ success: true });
});

app.post('/api/bots/:id/toggle', (req, res) => {
    const b = activeBots.get(req.params.id);
    if (!b) return res.status(404).json({ success: false });
    const type = req.body.type;
    b.settings[type] = !b.settings[type];
    if (b.pushLog) b.pushLog(`⚙️ ${type} 已${b.settings[type] ? '开启' : '关闭'}`, b.settings[type] ? 'text-blue-400' : 'text-slate-400');
    saveBotsConfig();
    res.json({ success: true });
});

app.delete('/api/bots/:id', (req, res) => {
    const b = activeBots.get(req.params.id);
    if (b) {
        if (b.afkTimer) clearInterval(b.afkTimer);
        if (b.instance) {
            try { b.instance.end(); } catch (e) {}
        }
        activeBots.delete(req.params.id);
        saveBotsConfig();
    }
    res.json({ success: true });
});

// ==================== 前端 ====================
app.get('/', (req, res) => {
    res.send(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Pathfinder PRO 2025</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800;900&display=swap" rel="stylesheet">
    <style>
        body { font-family: 'Inter', sans-serif; background: #030712; color: #e2e8f0; background-image: radial-gradient(at 0% 0%, rgba(16, 185, 129, 0.08) 0px, transparent 50%), radial-gradient(at 100% 0%, rgba(59, 130, 246, 0.08) 0px, transparent 50%), radial-gradient(at 100% 100%, rgba(139, 92, 246, 0.08) 0px, transparent 50%); min-height: 100vh; }
        .glass { background: rgba(15, 23, 42, 0.6); backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); border: 1px solid rgba(255, 255, 255, 0.08); box-shadow: 0 4px 30px rgba(0, 0, 0, 0.2); }
        .card-hover { transition: all 0.3s ease; } .card-hover:hover { transform: translateY(-4px); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.4); border-color: rgba(255, 255, 255, 0.15); }
        .status-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; } .online { background: #10b981; box-shadow: 0 0 8px #10b981; animation: pulse 2s infinite; } .offline { background: #ef4444; box-shadow: 0 0 8px #ef4444; }
        @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
        .input-dark { background: rgba(2, 6, 23, 0.8); border: 1px solid rgba(255, 255, 255, 0.1); transition: all 0.2s; } .input-dark:focus { border-color: #3b82f6; box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.3); outline: none; }
        .btn-primary { background: linear-gradient(135deg, #3b82f6, #2563eb); box-shadow: 0 4px 15px rgba(59, 130, 246, 0.3); transition: all 0.2s; } .btn-primary:hover { box-shadow: 0 6px 20px rgba(59, 130, 246, 0.5); transform: translateY(-1px); }
        .log-box::-webkit-scrollbar { width: 4px; } .log-box::-webkit-scrollbar-track { background: rgba(0,0,0,0.2); border-radius: 10px; } .log-box::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 10px; }
        .toggle-btn { transition: all 0.2s ease; border: 1px solid transparent; } .toggle-btn:active { transform: scale(0.95); } .toggle-btn.off { background: rgba(30, 41, 59, 0.8); border-color: rgba(255,255,255,0.05); color: #94a3b8; } .toggle-btn.off:hover { background: rgba(51, 65, 85, 0.8); }
    </style>
</head>
<body class="p-4 md:p-8 pb-24">
    <div class="max-w-7xl mx-auto">
        <header class="flex flex-col md:flex-row justify-between items-center mb-10 gap-6">
            <div>
                <h1 class="text-4xl font-black bg-gradient-to-r from-blue-400 via-emerald-400 to-purple-400 bg-clip-text text-transparent uppercase tracking-tighter">Pathfinder PRO</h1>
                <p class="text-slate-500 text-sm mt-1 font-medium tracking-wide">Minecraft 拟人挂机系统 · 精简优化版</p>
            </div>
            <div class="glass p-2 rounded-2xl flex gap-2 w-full md:w-auto border border-white/10">
                <input id="h" placeholder="IP:端口" class="input-dark rounded-xl px-4 py-2.5 text-sm text-white flex-1 md:w-48">
                <input id="u" placeholder="用户名" class="input-dark rounded-xl px-4 py-2.5 text-sm text-white md:w-36">
                <button onclick="addBot()" class="btn-primary text-white px-6 py-2.5 rounded-xl text-sm font-bold active:scale-95">部署角色</button>
            </div>
        </header>
        <div id="list" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"></div>
    </div>

    <div id="mem-bar" class="fixed bottom-6 right-6 p-4 glass rounded-2xl flex items-center gap-4 z-40 shadow-2xl border border-white/10">
        <div class="flex flex-col items-center justify-center">
            <span id="mem-percent" class="text-xl font-black text-white tracking-tight">0.0%</span>
            <span class="text-[9px] font-bold text-slate-500 uppercase tracking-widest">RAM</span>
        </div>
        <div class="w-28 h-2 bg-slate-800 rounded-full overflow-hidden shadow-inner">
            <div id="mem-progress" class="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-700 rounded-full" style="width: 0%"></div>
        </div>
    </div>

    <script>
        async function updateUI() {
            const r = await fetch('/api/bots');
            const d = await r.json();
            document.getElementById('list').innerHTML = d.bots.map(b => \`
                <div class="glass rounded-3xl overflow-hidden border-t-4 \${b.status==='在线'?'border-emerald-500':'border-red-500'} card-hover flex flex-col">
                    <div class="p-6 flex-1 flex flex-col gap-4">
                        <div class="flex justify-between items-center">
                            <div>
                                <div class="flex items-center gap-2.5">
                                    <h3 class="text-xl font-extrabold tracking-tight">\${b.username}</h3>
                                    <span class="px-2.5 py-1 rounded-full text-[10px] font-bold flex items-center gap-1.5 \${b.status==='在线'?'bg-emerald-500/20 text-emerald-400':'bg-red-500/20 text-red-400'}">
                                        <span class="status-dot \${b.status==='在线'?'online':'offline'}"></span>\${b.status}
                                    </span>
                                </div>
                                <p class="text-xs text-slate-500 mt-1 font-medium">\${b.host}:\${b.port}</p>
                            </div>
                            <button onclick="removeBot('\${b.id}')" class="w-8 h-8 rounded-full bg-slate-800 hover:bg-red-600 hover:text-white text-slate-500 transition-colors flex items-center justify-center text-sm font-bold shadow-inner">✕</button>
                        </div>
                        <div class="log-box bg-black/60 rounded-2xl p-4 h-40 overflow-y-auto font-mono text-[11px] border border-slate-800/50 shadow-inner">
                            \${(b.logs||[]).map(l => \`<div class="mb-1.5 \${l.color||''} flex"><span class="opacity-30 mr-2 shrink-0 select-none">[\${l.time}]</span><span>\${l.msg}</span></div>\`).join('')}
                        </div>
                        <div class="grid grid-cols-3 gap-2">
                            <button onclick="toggle('\${b.id}','walk')" class="toggle-btn \${b.settings.walk?'bg-emerald-600/90 shadow-lg shadow-emerald-500/30 text-white':'off'} py-2.5 rounded-xl text-xs font-bold">👣 走动</button>
                            <button onclick="toggle('\${b.id}','jump')" class="toggle-btn \${b.settings.jump?'bg-blue-600/90 shadow-lg shadow-blue-500/30 text-white':'off'} py-2.5 rounded-xl text-xs font-bold">⬆️ 跳跃</button>
                            <button onclick="toggle('\${b.id}','chat')" class="toggle-btn \${b.settings.chat?'bg-orange-600/90 shadow-lg shadow-orange-500/30 text-white':'off'} py-2.5 rounded-xl text-xs font-bold">💬 喊话</button>
                        </div>
                    </div>
                </div>
            \`).join('');
        }

        async function addBot() {
            await fetch('/api/bots', {
                method: 'POST',
                headers: {'Content-Type':'application/json'},
                body: JSON.stringify({ host: document.getElementById('h').value, username: document.getElementById('u').value })
            });
            updateUI();
        }
        async function toggle(id, type) {
            await fetch('/api/bots/'+id+'/toggle', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({type}) });
            updateUI();
        }
        async function removeBot(id) {
            if (!confirm('确认移除？')) return;
            await fetch('/api/bots/'+id, { method:'DELETE' });
            updateUI();
        }
        async function updateSystemStatus() {
            try {
                const r = await fetch('/api/system/status');
                const d = await r.json();
                document.getElementById('mem-percent').innerText = d.percent + '%';
                document.getElementById('mem-progress').style.width = d.percent + '%';
                const prog = document.getElementById('mem-progress');
                if (parseFloat(d.percent) > 80) prog.className = "h-full bg-gradient-to-r from-red-500 to-orange-400 transition-all duration-700 rounded-full";
                else prog.className = "h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-700 rounded-full";
            } catch(e){}
        }

        setInterval(() => { updateUI(); updateSystemStatus(); }, 3000);
        updateUI();
        updateSystemStatus();
    </script>
</body>
</html>`);
});

// ==================== 启动 ====================
const PORT = process.env.PORT || 4681;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ 服务已启动，端口 ${PORT}`);
    if (fsSync.existsSync(CONFIG_FILE)) {
        try {
            const saved = JSON.parse(fsSync.readFileSync(CONFIG_FILE, 'utf8'));
            saved.forEach(b => {
                const id = 'bot_' + Math.random().toString(36).substr(2, 5);
                createSmartBot(id, b.host, b.port, b.username, b.logs || [], b.settings);
            });
        } catch (e) {}
    }
});
