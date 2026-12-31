auto.waitFor();

// ===== 外部配置文件加载（隐私配置不入库，统一读取 spark_config.json） =====
function loadExternalConfig() {
    let cfgPath = "/storage/emulated/0/脚本/spark_config.json";
    let def = {
        friends: ["好友昵称1", "好友昵称2"],
        groupNames: ["群聊昵称"],
        forceSend: false,
        pushToken: "",
        notifyEveryTime: false,
        glmApiKey: "",
        glmModel: "glm-4.7-flash",
        useAiCopywriting: true
    };
    if (!files.exists(cfgPath)) {
        alert("缺少配置文件", "未找到 " + cfgPath + "\n\n请把 spark_config.example.json 复制一份改名为 spark_config.json，填好好友昵称后放到手机 内部存储/脚本/ 目录下再运行。");
        exit();
        return def;
    }
    try {
        let raw = files.read(cfgPath);
        let obj = JSON.parse(raw);
        if (!obj || typeof obj !== "object") throw new Error("配置根节点不是JSON对象");
        if (Array.isArray(obj.friends)) def.friends = obj.friends;
        if (Array.isArray(obj.groupNames)) def.groupNames = obj.groupNames;
        if (typeof obj.forceSend === "boolean") def.forceSend = obj.forceSend;
        if (typeof obj.pushToken === "string") def.pushToken = obj.pushToken;
        if (typeof obj.notifyEveryTime === "boolean") def.notifyEveryTime = obj.notifyEveryTime;
        if (typeof obj.glmApiKey === "string") def.glmApiKey = obj.glmApiKey;
        if (typeof obj.glmModel === "string" && obj.glmModel) def.glmModel = obj.glmModel;
        if (typeof obj.useAiCopywriting === "boolean") def.useAiCopywriting = obj.useAiCopywriting;
    } catch (e) {
        alert("配置文件格式错误", "spark_config.json 解析失败（检查引号、逗号是否为英文符号）：\n" + String(e));
        exit();
        return def;
    }
    return def;
}

let config = loadExternalConfig();

// ====== 1. 运行参数（全部由 spark_config.json 统一控制） ======
let friends = config.friends;       // 续火花目标昵称列表
let groupNames = config.groupNames; // 群聊昵称列表（走群口吻文案）
let forceSend = config.forceSend;   // false=今天已发自动跳过；true=强制重发（仅调试用）
let pushToken = config.pushToken;   // Pushplus 用户 Token，留空 "" 不推送微信
let notifyEveryTime = config.notifyEveryTime; // false=仅失败/异常时推送；true=每次运行都推送
let glmApiKey = config.useAiCopywriting ? config.glmApiKey : ""; // 智谱免费 API Key，留空则用本地词库
let glmModel = config.glmModel;     // 默认 glm-4.7-flash（智谱官方免费模型）
let quickWords = ["续火花", "早点睡", "晚安", "哈欠", "赞"];
// 屏幕分辨率自适应缩放因子（基准分辨率 720x1600，在该分辨率下比例=1，与原实测坐标完全一致）
let SCALE_X = device.width / 720.0;
let SCALE_Y = device.height / 1600.0;

// 本地文本文件记录今日已发名单
let logPath = "/storage/emulated/0/脚本/spark_sent_log.txt";
function getTodayStr() {
    let d = new Date();
    let m = d.getMonth() + 1;
    let day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" + m : m) + "-" + (day < 10 ? "0" + day : day);
}
function loadSentToday(todayStr) {
    try {
        if (!files.exists(logPath)) return [];
        let content = files.read(logPath);
        if (!content) return [];
        let lines = content.split("\n");
        if (lines.length === 0 || lines[0].trim() !== todayStr) return [];
        let arr = [];
        for (let i = 1; i < lines.length; i++) {
            let s = lines[i].trim();
            if (s) arr.push(s);
        }
        return arr;
    } catch (e) { return []; }
}
function saveSentToday(todayStr, arr) {
    try {
        files.write(logPath, todayStr + "\n" + arr.join("\n"));
    } catch (e) {}
}

let todayKey = getTodayStr();
let sentToday = loadSentToday(todayKey);
// 本轮真正需要发送的待办集合（自动剔除今天已发过的）
let pending = [];
for (let i = 0; i < friends.length; i++) {
    if (forceSend || sentToday.indexOf(friends[i]) === -1) {
        if (pending.indexOf(friends[i]) === -1) pending.push(friends[i]);
    }
}
let failList = [];
let fatalMsg = "";

// ====== 2. 基础控件与状态判断 ======
function findBottomTabs() {
    let frames = className("android.widget.FrameLayout").find();
    let tabs = [];
    for (let i = 0; i < frames.size(); i++) {
        let b = frames.get(i).bounds();
        if (frames.get(i).clickable() && b.width() >= 140 * SCALE_X && b.width() <= 148 * SCALE_X && Math.abs(b.top - 1503 * SCALE_Y) < 20 * SCALE_Y && b.height() >= 90 * SCALE_Y && b.height() <= 105 * SCALE_Y) {
            tabs.push(frames.get(i));
        }
    }
    tabs.sort(function (a, b2) { return a.bounds().left - b2.bounds().left; });
    return tabs;
}

// 底部有可编辑输入框 = 当前在聊天页/群聊页（消息列表页底部没有输入框）
function inChatWindow() {
    let eds = editable(true).find();
    for (let i = 0; i < eds.size(); i++) {
        if (eds.get(i).bounds().centerY() > device.height * 0.8) return true;
    }
    return false;
}

// 开局用一次：强制归位到抖音消息列表并归顶（只在开局执行）
function initToListTop() {
    for (let attempt = 0; attempt < 4; attempt++) {
        if (!inChatWindow() && findBottomTabs().length >= 5) {
            findBottomTabs()[3].click();
            sleep(2000);
            if (!inChatWindow() && findBottomTabs().length >= 5) break;
        }
        back();
        sleep(1200);
        if (findBottomTabs().length < 5) {
            app.launch("com.ss.android.ugc.aweme");
            sleep(2500);
        }
    }
    if (inChatWindow() || findBottomTabs().length < 5) return false;

    // 下拉归顶 6 次
    for (let k = 0; k < 6; k++) {
        if (inChatWindow()) return false;
        swipe(Math.round(360 * SCALE_X), Math.round(450 * SCALE_Y), Math.round(360 * SCALE_X), Math.round(950 * SCALE_Y), 300);
        sleep(1000);
    }
    sleep(1800);
    return !inChatWindow();
}

// 发完后退回消息列表：只按 back，不点Tab、不多退，尽量保留原滚动位置
function backToListKeepPos() {
    for (let k = 0; k < 3; k++) {
        if (!inChatWindow() && findBottomTabs().length >= 5) return true;
        back();
        sleep(1500);
    }
    return (!inChatWindow() && findBottomTabs().length >= 5);
}

// ====== 3. 单趟扫描：整行匹配与点击 ======
function descMatchName(d, targetName) {
    if (!d) return false;
    let clean = d.replace(/\s+/g, "");
    if (clean.indexOf(targetName) !== 0) return false;
    let nextCh = clean.charAt(targetName.length);
    return nextCh === "," || nextCh === "，" || nextCh === "[" || /[0-9]/.test(nextCh);
}

// 一次抓出当前屏幕正中间所有完整的会话整行（按屏幕比例换算后对应正常Button行高），按从上到下排序
function collectVisibleRows() {
    let list = [];
    let bs = className("android.widget.Button").find();
    for (let i = 0; i < bs.size(); i++) {
        let b = bs.get(i);
        let r = b.bounds();
        let h = r.bottom - r.top;
        if (b.clickable() && h >= 115 * SCALE_Y && h <= 150 * SCALE_Y && r.top >= 330 * SCALE_Y && r.bottom <= 1390 * SCALE_Y) {
            let d = b.desc();
            if (d) list.push({ desc: d, top: r.top, btn: b });
        }
    }
    list.sort(function (a, b2) { return a.top - b2.top; });
    return list;
}

// 在当前屏幕可见行里，从上往下找第一个命中 pending 集合的行
function matchRow(rows, pendingList) {
    for (let i = 0; i < rows.length; i++) {
        for (let j = 0; j < pendingList.length; j++) {
            if (descMatchName(rows[i].desc, pendingList[j])) {
                return { name: pendingList[j], desc: rows[i].desc, top: rows[i].top };
            }
        }
    }
    return null;
}

// 二次静止校验后再点击
function clickMatchedRow(m) {
    if (inChatWindow()) return false;
    sleep(800);
    let rows2 = collectVisibleRows();
    for (let i = 0; i < rows2.length; i++) {
        if (rows2[i].desc === m.desc && Math.abs(rows2[i].top - m.top) < 5) {
            if (inChatWindow()) return false;
            return rows2[i].btn.click();
        }
    }
    return false; // 位置变了说明列表还在动，本轮先不点（主循环会自然重试或滑动）
}

// 校验进入的聊天页顶部确实是目标昵称
function checkHeader(targetName) {
    let topList = textContains(targetName).find();
    for (let i = 0; i < topList.size(); i++) {
        if (topList.get(i).bounds().centerY() < device.height * 0.12) return true;
    }
    return false;
}

// ====== 4. 三级发送模块（v4防假成功版：气泡计数验证） ======
function findQuickBtn(label) {
    let tList = text(label).find();
    for (let i = 0; i < tList.size(); i++) {
        let w = tList.get(i);
        if (w.bounds().centerY() > device.height * 0.8) return w;
    }
    let dList = desc(label).find();
    for (let j = 0; j < dList.size(); j++) {
        let w2 = dList.get(j);
        if (w2.bounds().centerY() > device.height * 0.8) return w2;
    }
    return null;
}

// 找底部正常的聊天输入框（排除带“搜索”提示的联想搜索框）
function findChatBox() {
    let boxes = editable(true).find();
    let fallback = null;
    for (let i = 0; i < boxes.size(); i++) {
        let b = boxes.get(i);
        let r = b.bounds();
        if (r.centerY() <= device.height * 0.8) continue;
        let t = b.text() || "";
        if (t.indexOf("搜索") !== -1 || t.indexOf("搜一搜") !== -1) continue;
        if (t.indexOf("发消息") !== -1 || t.indexOf("按住说话") !== -1) return b;
        if (!fallback) fallback = b;
    }
    return fallback;
}

// 数当前屏幕聊天记录区里非输入框的指定文字气泡数量
function countBubbles(content) {
    let ts = text(content).find();
    let cnt = 0;
    for (let i = 0; i < ts.size(); i++) {
        let w = ts.get(i);
        let t = w.text() || "";
        if (t.trim() !== content) continue;
        let cy = w.bounds().centerY();
        if (cy > 150 && cy < device.height * 0.85) cnt++;
    }
    return cnt;
}

// 第1级打字发送：最多重试3次，且必须回读到新增气泡才算成功
function trySendText(content) {
    for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
            back(); // 收起可能弹出的联想面板/键盘
            sleep(1000);
        }
        let box = findChatBox();
        if (!box) { sleep(800); continue; }

        let beforeCnt = countBubbles(content);
        let curText = box.text() || "";
        if (curText && curText.indexOf("发消息") === -1 && curText !== content) {
            box.setText("");
            sleep(400);
        }

        if (!box.setText(content)) {
            sleep(600);
            continue;
        }
        sleep(1300);

        let by = box.bounds().centerY();
        let tBtns = text("发送").find();
        for (let i = 0; i < tBtns.size(); i++) {
            let c = tBtns.get(i);
            if (Math.abs(c.bounds().centerY() - by) < 150 && c.click()) break;
        }
        if (countBubbles(content) === beforeCnt) {
            // 文字“发送”没点成时，再查一次 desc=发送
            let dBtns = desc("发送").find();
            for (let j = 0; j < dBtns.size(); j++) {
                let c2 = dBtns.get(j);
                if (Math.abs(c2.bounds().centerY() - by) < 150 && c2.click()) break;
            }
        }
        sleep(1500);

        if (countBubbles(content) > beforeCnt) return true; // 真多出气泡了才算成功
    }
    return false;
}

function trySendQuick() {
    for (let i = 0; i < quickWords.length; i++) {
        let btn = findQuickBtn(quickWords[i]);
        if (btn && btn.click()) return true;
    }
    return false;
}

function removeFromArray(arr, val) {
    let idx = arr.indexOf(val);
    if (idx !== -1) arr.splice(idx, 1);
}


// ===== 5. 文案模块：本地时段词库（保底） + AI一次批量生成（增强） =====
let morningPool = [
    "早啊，今天起得来吗", "吃早饭了没", "今天第一节有课不", "今天外面冷不冷", "今天课多不多", "昨晚睡得咋样",
    "早，今天也是早起的一天", "这个点你已经起了吧", "早上好呀，今天加油", "早上感觉冷吗", "起了吗起了吗", "早啊，早饭别凑合",
    "早，昨晚几点睡的", "今天精神咋样", "早上太阳看着不错", "吃早饭没，别饿着上课", "今天有早课吗", "早啊，新的一天",
    "刚醒没多久，你呢", "早上好冷，多穿点", "早啊，今天忙不忙", "今天起得早不早", "早，今天心情咋样", "早饭准备吃啥"
];
let noonPool = [
    "中午吃啥呢，给点参考", "吃了吗，我还在纠结吃啥", "今天去食堂还是点外卖", "这个点该吃饭了吧", "中午吃的啥好吃的", "今天食堂人多不多",
    "午休了没，还是还在忙", "上午课多吗，终于熬到中午", "今天有点冷，吃点热乎的没", "在干嘛呢，吃饭了没", "中午准备吃啥呀", "吃到啥好吃的推荐一下",
    "今天午饭吃点啥好纠结", "这个点你吃完饭了没", "中午休息会儿没", "感觉今天过得好快，都中午了", "忙完一阵了，你吃了吗", "中午吃面还是吃饭",
    "今天天气咋样，冷不冷", "吃饱了容易困，你困不困", "中午吃的啥，让我参考下", "有啥好吃的外卖推荐不", "在忙啥呢，午饭别凑合", "冒个泡，中午吃的啥"
];
let afternoonPool = [
    "下午好困，你困不困", "这个点还在上课吗", "下午忙不忙，摸会儿鱼", "今天时间过得好慢", "在干嘛呢，这会儿有空不", "下午有点无聊，聊两句",
    "外面出太阳了吗", "下午茶时间到，吃点啥没", "下午感觉人都在犯困", "这会儿在忙啥呢", "今天下午课多不多", "终于到下午后半场了",
    "摸鱼中，你在干啥", "今天有没有出去玩", "下午吃点啥零食没", "还在忙吗，休息会儿", "感觉下午时间最熬人", "你们那儿现在冷不冷",
    "今天过得还顺利不", "在宿舍躺着还是在外面", "下午喝奶茶了吗", "这个点有点饿了，你饿不", "冒个泡，下午好", "你们下午几点下课"
];
let nightPool = [
    "晚上吃啥了，让我参考下", "吃完饭了没", "晚上准备干啥，出去玩吗", "今天过得咋样", "这个点在忙啥呢", "躺床上了吗，今天有点累",
    "晚上有啥活动不", "今天的晚饭吃得咋样", "在干嘛呢，忙完了没", "今天累不累，早点休息", "晚上有点无聊，你在干嘛", "吃完饭出去逛了没",
    "今天上课累不累", "这个点应该吃完饭了吧", "晚上吃的啥好吃的", "准备啥时候睡", "今天有没有什么好玩的事", "洗漱完了没，准备躺平",
    "晚上外面冷不冷", "这会儿在刷手机吗", "今天过得充实不", "吃了吗，晚上别饿肚子", "在吗，随便聊两句", "今天心情咋样"
];
let groupPool = [
    "家人们都在干嘛呢", "兄弟们今天忙不忙", "群里冒个泡，都在不", "大家都吃了吗", "今天群里这么安静吗",
    "兄弟们今天过得咋样", "家人们出来冒个泡", "都在忙啥，聊两句", "今天有啥八卦分享不", "群里还有人在线不"
];

let msgLogPath = "/storage/emulated/0/脚本/spark_last_msg.txt";
let lastMsgMap = {};
try {
    if (files.exists(msgLogPath)) {
        let txt = files.read(msgLogPath);
        if (txt) {
            let ls = txt.split("\n");
            for (let i = 0; i < ls.length; i++) {
                let p = ls[i].split("|");
                if (p.length >= 2 && p[0]) lastMsgMap[p[0]] = p.slice(1).join("|");
            }
        }
    }
} catch (e) {}
function saveLastMsg(name, msg) {
    if (!name || !msg) return;
    lastMsgMap[name] = msg;
    try {
        let lines = [];
        for (let k in lastMsgMap) {
            if (lastMsgMap.hasOwnProperty(k)) lines.push(k + "|" + lastMsgMap[k]);
        }
        files.write(msgLogPath, lines.join("\n"));
    } catch (e) {}
}

let msgSource = "本地时段词库";
let localQueue = [];
let localIdx = 0;
let localGroupQueue = [];
let localGroupIdx = 0;
let aiNormalQueue = [];
let aiGroupQueue = [];

function shuffleArr(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        let j = random(0, i);
        let tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
}
function getCurrentSlot() {
    let h = new Date().getHours();
    if (h >= 6 && h < 11) return { label: "早上（6点到11点）", pool: morningPool };
    if (h >= 11 && h < 14) return { label: "中午（11点到14点）", pool: noonPool };
    if (h >= 14 && h < 18) return { label: "下午（14点到18点）", pool: afternoonPool };
    return { label: "晚上（18点到24点）", pool: nightPool };
}
function takeFromPool(arr, avoidText) {
    if (!arr || arr.length === 0) return "";
    let pickIdx = 0;
    for (let i = 0; i < arr.length; i++) {
        if (arr[i] !== avoidText) { pickIdx = i; break; }
    }
    return arr.splice(pickIdx, 1)[0];
}
let _localIdxUsed = null;

function fetchAiMessages(slotLabel) {
    let emptyRes = { normal: [], group: "" };
    if (!glmApiKey || !glmApiKey.trim()) return emptyRes;
    try {
        let prompt = "现在是北京时间，时段是" + slotLabel + "。请写24句适合发给大学同学的超短日常闲聊句子，用来随手打招呼保持联系。\n"
            + "要求：\n"
            + "1. 每句6到14个汉字，口语化、自然、不油腻，像同学随手打字，有日常小画面感，对方看一眼就愿意顺手回一句；\n"
            + "2. 时间感必须严格匹配当前时段（比如中午只说中午相关的话，绝不说早上好或晚上好），不要暧昧、不要土味情话、不要emoji、不要连环查户口、不要像客服；\n"
            + "3. 另加最后1句适合发同学小群里的热闹短句，单独一行并以“群：”两个字开头，这句要匹配当前时段；\n"
            + "4. 其余每句单独一行，只输出句子本身，不要序号、不要引号、不要markdown符号、不要任何解释说明。";
        let payload = {
            model: glmModel,
            thinking: { type: "disabled" },
            max_tokens: 1200,
            temperature: 1.0,
            messages: [
                { role: "system", content: "你是一个普通大学生，平时和同学发私信随口闲聊，说话简短接地气。" },
                { role: "user", content: prompt }
            ]
        };
        let res = http.post("https://open.bigmodel.cn/api/paas/v4/chat/completions",
            JSON.stringify(payload),
            {
                headers: { "Content-Type": "application/json", "Authorization": "Bearer " + glmApiKey.trim() },
                contentType: "application/json",
                timeout: 15000
            });
        let bodyStr = "";
        try { bodyStr = res.body.string(); } catch (be) { bodyStr = String(res.body); }
        let obj = JSON.parse(bodyStr);
        if (!obj || !obj.choices || !obj.choices.length) return emptyRes;
        let content = obj.choices[0].message.content || "";
        let rawLines = content.split("\n");
        let normals = [], groups = [];
        for (let i = 0; i < rawLines.length; i++) {
            let t = rawLines[i].trim();
            t = t.replace(/^[\d一二三四五六七八九十]+[\.、\)）:\：\s]+/, "");
            t = t.replace(/^[-*•]\s*/, "");
            t = t.replace(/^[“"‘']+|[”"’']+$/g, "").trim();
            if (!t) continue;
            if (t.indexOf("群：") !== -1 || t.indexOf("【群】") !== -1) {
                let g = t.replace(/【群】|群：/g, "").trim();
                if (g.length >= 4 && g.length <= 16 && g.indexOf("|") === -1) groups.push(g);
                continue;
            }
            if (t.length >= 5 && t.length <= 16 && t.indexOf("|") === -1 && t.indexOf("http") === -1) {
                if (normals.indexOf(t) === -1) normals.push(t);
            }
        }
        return { normal: normals, group: groups };
    } catch (e) {
        return emptyRes;
    }
}

// 启动时准备本轮文案池：优先AI，抽空或不足时自动用本地时段词库补齐
(function prepareMessages() {
    let slot = getCurrentSlot();
    localQueue = shuffleArr(slot.pool.slice());
    localGroupQueue = shuffleArr(groupPool.slice());
    if (glmApiKey && glmApiKey.trim()) {
        toast("正在请求AI生成本轮文案...");
        let bestAi = { normal: [], group: [] };
        // 免费模型偶尔429限流（1305访问量过大），最多尝试4次，每次间隔2.5秒，一旦够10句就提前停
        for (let attempt = 1; attempt <= 4; attempt++) {
            let ai = fetchAiMessages(slot.label);
            if (ai.normal.length > bestAi.normal.length) bestAi = ai;
            if (bestAi.normal.length >= 10) break;
            if (attempt < 4) sleep(2500);
        }
        aiNormalQueue = shuffleArr(bestAi.normal);
        aiGroupQueue = shuffleArr(bestAi.group);
        if (aiNormalQueue.length >= 5) {
            msgSource = "AI生成（" + aiNormalQueue.length + "句" + (aiNormalQueue.length < pending.length ? "，不足本地补" : "") + "）";
        } else {
            msgSource = "本地时段词库（AI繁忙/未取到，已自动兜底）";
        }
    }
})();

function pickMsgFor(name) {
    let isGroup = groupNames.indexOf(name) !== -1;
    if (isGroup) {
        let gm = takeFromPool(aiGroupQueue, lastMsgMap[name]);
        if (gm) return gm;
        return takeFromPool(localGroupQueue, lastMsgMap[name]) || localGroupQueue[0] || groupPool[0];
    }
    let am = takeFromPool(aiNormalQueue, lastMsgMap[name]);
    if (am) return am;
    return takeFromPool(localQueue, lastMsgMap[name]) || localQueue[0] || noonPool[0];
}

// ====== 5. 主流程：单趟扫描循环 ======
try {
    if (pending.length > 0) {
        app.launch("com.ss.android.ugc.aweme");
        sleep(2500);

        if (initToListTop()) {
            let scrollCount = 0;
            let stuckCount = 0;

            while (pending.length > 0 && scrollCount < 40) {
                // 每次循环开头确认自己在消息列表页（若意外在聊天页先退回）
                if (!backToListKeepPos()) {
                    initToListTop();
                }

                let rows = collectVisibleRows();
                let m = matchRow(rows, pending);

                if (m) {
                    toast("当前屏幕找到：" + m.name + "（剩余待办 " + pending.length + " 人）");
                    let clicked = clickMatchedRow(m);
                    sleep(2500);
                    let ok = false;
                    let msg = "";

                    // 确认确实进入了聊天页，且顶部昵称就是目标本人
                    if (clicked && inChatWindow() && checkHeader(m.name)) {
                        sleep(1200);
                        msg = pickMsgFor(m.name);
                        if (trySendText(msg)) ok = true;
                        else {
                            sleep(1000);
                            if (trySendQuick()) ok = true;
                        }
                    }

                    // 无论成功或失败，先把这个人从本轮待办移除（防止死循环）
                    removeFromArray(pending, m.name);
                    if (ok) {
                        sentToday.push(m.name);
                        saveSentToday(todayKey, sentToday);
                        saveLastMsg(m.name, msg);
                    } else {
                        failList.push(m.name);
                        try { device.vibrate(1500); } catch (e) {}
                    }

                    // 发完退回当前位置（不点Tab、不归顶），好友间随机间隔3~5秒
                    backToListKeepPos();
                    sleep(random(3000, 5000));
                    // 退回后直接 continue，重新读取当前屏幕继续找剩下的人（不主动上滑或归顶）
                    continue;
                } else {
                    // 当前屏幕没有待办目标 → 向下小步滚约2行（相邻屏重叠4行以上，不漏人）
                    let prevTopDesc = rows.length > 0 ? rows[0].desc : "";
                    swipe(Math.round(360 * SCALE_X), Math.round(1080 * SCALE_Y), Math.round(360 * SCALE_X), Math.round(780 * SCALE_Y), 400);
                    sleep(1800);
                    scrollCount++;

                    // 检测是否滑到列表最底部不动了
                    let afterRows = collectVisibleRows();
                    let newTopDesc = afterRows.length > 0 ? afterRows[0].desc : "";
                    if (newTopDesc !== "" && newTopDesc === prevTopDesc) {
                        stuckCount++;
                        if (stuckCount >= 2) break; // 列表已到底，结束扫描
                    } else {
                        stuckCount = 0;
                    }
                }
            }
        } else {
            fatalMsg = "开局未能归位到消息列表页";
        }
    }
} catch (err) {
    fatalMsg = String(err);
}

try { home(); } catch (e) {}
sleep(800);
let summary = "今日累计已发：" + sentToday.length + " 人\n（" + sentToday.join("、") + "）";
if (failList.length > 0) {
    summary += "\n\n本次进入/发送失败：" + failList.join("、");
}
if (pending.length > 0) {
    summary += "\n\n列表扫描完仍未找到：" + pending.join("、") + "\n（可能昵称不一致或位置太靠后）";
}
if (failList.length === 0 && pending.length === 0) {
    summary += "\n\n本次名单全部处理成功，无遗漏！";
}
if (fatalMsg) {
    summary += "\n异常信息：" + fatalMsg;
}
summary += "\n\n文案来源：" + msgSource;
// ===== 微信推送提醒（Pushplus，token 来自外部配置文件） =====
if (pushToken && (notifyEveryTime || failList.length > 0 || pending.length > 0 || fatalMsg)) {
    try {
        http.post("http://www.pushplus.plus/send", {
            token: pushToken,
            title: "抖音续火花提醒",
            content: summary,
            template: "txt"
        });
    } catch (pushErr) {}
}
toast("本轮续火花执行完毕");
alert("续火花执行报告", summary);
//（注：内容由AI生成）
