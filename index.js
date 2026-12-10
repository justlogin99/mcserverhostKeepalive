/**
 * Pathfinder PRO 精简优化版
 * - 保留原版连接/重连逻辑
 * - 去掉 pathfinder、翼龙、应用中心
 * - 优化内存（viewDistance tiny + 简单移动）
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

// ==================== 内存监控（温和版） ====================
function getMemoryStatus() {
    const used = process.memoryUsage().rss;
    let total = os.totalmem();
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

    const defaultSettings = {
        walk: true,
        jump: true,
        chat: false
    };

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
            bot.settings.viewDistance = 'tiny'; // 关键：降低内存
            pushLog('✅ 成功进入服务器', 'text-emerald-400 font-bold');

            // 进服打招呼
            setTimeout(() => {
                if (bot.entity) bot.chat('大家好呀~');
            }, 2000);

            // 清理旧定时器
            if (botMeta.afkTimer) clearInterval(botMeta.afkTimer);

            botMeta.afkTimer = setInterval(() => {
                if (!bot.entity) return;

                // 偶尔跳跃
                if (botMeta.settings.jump && Math.random() > 0.7) {
                    bot.setControlState('jump', true);
                    setTimeout(() => {
                        if (bot.entity) bot.setControlState('jump', false);
                    }, 400);
                }

                // 偶尔走几步（简单控制，不用 pathfinder）
                if (botMeta.settings.walk && Math.random() > 0.75) {
                    const dirs = ['forward', 'back', 'left', 'right'];
                    const dir = dirs[Math.floor(Math.random() * dirs.length)];
                    bot.setControlState(dir, true);
                    setTimeout(() => {
                        if (bot.entity) bot.setControlState(dir, false);
                    }, 600 + Math.random() * 800);
                }

                // 偶尔说话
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
    botMeta.pushLog?.(`⚠️ 断开 (${reason})，10秒后重连`, 'text-yellow-400');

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
    b.pushLog?.(`⚙️ ${type} 已${b.settings[type] ? '开启' : '关闭'}`);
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

// ==================== 前端面板 ====================
app.get('/', (req, res) => {
    res.send(`
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Pathfinder PRO 精简版</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>
        body { background: #030712; color: #e2e8f0; font-family: system-ui, sans-serif; }
        .glass { background: rgba(15,23,42,0.7); border: 1px solid rgba(255,255,255,0.08); }
        .log-box { font-family: ui-monospace, monospace; }
    </style>
</head>
<body class="p-6">
    <div class="max-w-6xl mx-auto">
        <h1 class="text-3xl font-bold mb-6 bg-gradient-to-r from-blue-400 to-emerald-400 bg-clip-text text-transparent">Pathfinder PRO 精简版</h1>
        
        <div class="glass rounded-2xl p-4 mb-6 flex gap-3 flex-wrap">
            <input id="host" placeholder="IP:端口" class="bg-slate-900 border border-slate-700 rounded-xl px-4 py-2 text-sm flex-1 min-w-[200px]">
            <input id="user" placeholder="用户名" class="bg-slate-900 border border-slate-700 rounded-xl px-4 py-2 text-sm w-40">
            <button onclick="addBot()" class="bg-blue-600 hover:bg-blue-500 px-6 py-2 rounded-xl text-sm font-bold">部署</button>
        </div>

        <div id="list" class="grid grid-cols-1 md:grid-cols-2 gap-4"></div>

        <div class="fixed bottom-4 right-4 glass rounded-xl px-4 py-2 text-sm">
            内存: <span id="mem">0%</span>
        </div>
    </div>

    <script>
        async function updateUI() {
            const r = await fetch('/api/bots');
            const d = await r.json();
            document.getElementById('list').innerHTML = d.bots.map(b => \`
                <div class="glass rounded-2xl p-5 border-t-4 \${b.status==='在线'?'border-emerald-500':'border-red-500'}">
                    <div class="flex justify-between items-center mb-3">
                        <div>
                            <div class="font-bold text-lg">\${b.username}</div>
                            <div class="text-xs text-slate-400">\${b.host}:\${b.port} · \${b.status}</div>
                        </div>
                        <button onclick="removeBot('\${b.id}')" class="text-red-400 hover:text-red-300 text-xl">✕</button>
                    </div>
                    <div class="log-box bg-black/50 rounded-xl p-3 h-32 overflow-y-auto text-xs mb-3">
                        \${(b.logs||[]).map(l => \`<div class="\${l.color||''}">[\${l.time}] \${l.msg}</div>\`).join('')}
                    </div>
                    <div class="flex gap-2 text-xs">
                        <button onclick="toggle('\${b.id}','walk')" class="px-3 py-1.5 rounded-lg \${b.settings.walk?'bg-emerald-600':'bg-slate-700'}">走动</button>
                        <button onclick="toggle('\${b.id}','jump')" class="px-3 py-1.5 rounded-lg \${b.settings.jump?'bg-blue-600':'bg-slate-700'}">跳跃</button>
                        <button onclick="toggle('\${b.id}','chat')" class="px-3 py-1.5 rounded-lg \${b.settings.chat?'bg-orange-600':'bg-slate-700'}">喊话</button>
                    </div>
                </div>
            \`).join('');
        }

        async function addBot() {
            await fetch('/api/bots', {
                method: 'POST',
                headers: {'Content-Type':'application/json'},
                body: JSON.stringify({ host: document.getElementById('host').value, username: document.getElementById('user').value })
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
        async function updateMem() {
            const r = await fetch('/api/system/status');
            const d = await r.json();
            document.getElementById('mem').textContent = d.percent + '% (' + d.used + 'MB)';
        }

        setInterval(() => { updateUI(); updateMem(); }, 3000);
        updateUI(); updateMem();
    </script>
</body>
</html>
    `);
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
