// FlClash 覆写脚本（针对当前订阅优化）
// 用法：工具 -> 进阶配置 -> 脚本 -> 添加（文件导入或粘贴全文）
// 然后：配置 -> 订阅卡片 ⋮ -> 更多 -> 覆写 -> 模式选「脚本」-> 选中本脚本
// 订阅更新后脚本会自动重新套用，节点变化不影响分组和规则。
// 脚本不含任何节点凭据，只改分组、规则、DNS 和基础项；
// 服务商自带的私有 DNS 策略和 hosts 会原样保留，不要删。

var OPTIONS = {
  allowLan: false,      // 是否把代理共享给局域网其他设备；false 更安全
  enableAdsBlock: true, // 广告拦截默认开启；某个 App 异常时可在「广告拦截」组切到 DIRECT
  healthInterval: 240,  // 自动测速间隔（秒），越小越快发现死节点，测速流量略增
  tolerance: 80,        // 自动切换容差（ms），越大越不容易频繁换 IP
  preferredNodes: [],   // 实测好用的节点名/关键词，如 ["香港 01", "日本 03"]，优先排前面
  blockedNodes: [],     // 实测总超时的节点名/关键词，如 ["美国 02"]，从各组里排除
  blockQuic: false,     // true 时拦截国外 QUIC(UDP 443) 强制回退 TCP，UDP 差的节点可试
  preventDnsLeak: true, // TUN 下劫持 53 端口 DNS 并拦截绕过内核的明文 DNS，防泄露
  publicDnsPolicy: "REJECT", // App 私自查 8.8.8.8/1.1.1.1 等公共 DNS 时：REJECT 拦截逼它用内核 DNS（防泄露），DIRECT 直连放行（连通优先但泄露）
  customDirect: [],     // 自定义直连域名，如 ["example.com", "foo.cn"]，含子域名
  customProxy: []       // 自定义走代理域名，如 ["example.org"]
};

function main(config) {
  var proxies = config.proxies || [];
  // 重名节点改名去重：拼凑型订阅常有同名节点，新内核会因 duplicate name
  // 拒绝生成配置，导致整份订阅加载失败。第二个起加 #2、#3 后缀。
  var seenNames = {};
  proxies.forEach(function (p) {
    if (!p.name) return;
    if (seenNames[p.name]) {
      var i = 2, candidate = p.name + " #" + i;
      while (seenNames[candidate]) { i++; candidate = p.name + " #" + i; }
      p.name = candidate;
    }
    seenNames[p.name] = true;
  });
  var allNames = proxies.map(function (p) { return p.name; });
  // 排除信息/假节点和用户标记总超时的节点，避免自动组选到它们
  var badPattern = /官网|剩余|到期|流量|订阅|通知|公告|客服|群组|频道/;
  var names = allNames.filter(function (n) {
    if (badPattern.test(n)) return false;
    return !(OPTIONS.blockedNodes || []).some(function (k) { return n.indexOf(k) >= 0; });
  });
  if (names.length === 0) names = allNames;
  // 实测好用的节点排到池子前面：fallback 组会优先用，url-test 组也更容易选中
  function orderPreferred(list) {
    var pref = OPTIONS.preferredNodes || [];
    if (!pref.length) return list;
    var head = [], tail = [];
    list.forEach(function (n) {
      (pref.some(function (k) { return n.indexOf(k) >= 0; }) ? head : tail).push(n);
    });
    return head.concat(tail);
  }

  function pick(patterns) {
    return names.filter(function (n) {
      return patterns.some(function (re) { return re.test(n); });
    });
  }
  function uniq(arr) {
    var seen = {}, out = [];
    arr.forEach(function (x) { if (x && !seen[x]) { seen[x] = true; out.push(x); } });
    return out;
  }

  // ---- 按地区分节点（订阅改名时也能靠英文关键字兜底）----
  var regions = [
    { name: "香港", nodes: pick([/香港/, /Hong\s?Kong/i, /\bHK\b/i]) },
    { name: "台湾", nodes: pick([/台湾|台灣/, /Taiwan/i, /\bTW\b/i]) },
    { name: "日本", nodes: pick([/日本/, /Japan/i, /\bJP\b/i]) },
    { name: "新加坡", nodes: pick([/新加坡/, /Singapore/i, /\bSG\b/i]) },
    { name: "美国", nodes: pick([/美国|美國/, /United\s?States/i, /\bUS\b/i, /\bUSA\b/i]) },
    { name: "韩国", nodes: pick([/韩国|韓國/, /Korea/i, /\bKR\b/i]) },
    { name: "英国", nodes: pick([/英国|英國/, /United\s?Kingdom/i, /\bUK\b/i, /\bGB\b/i]) },
    { name: "瑞士", nodes: pick([/瑞士/, /Switzerland/i, /\bCH\b/i]) },
    { name: "越南", nodes: pick([/越南/, /Vietnam/i, /\bVN\b/i]) }
  ].filter(function (r) { return r.nodes.length > 0; });

  function regionGroup(name) {
    return regions.some(function (r) { return r.name === name; }) ? name : null;
  }
  function nodesOf(list) {
    var out = [];
    regions.forEach(function (r) {
      if (list.indexOf(r.name) >= 0) out = out.concat(r.nodes);
    });
    return uniq(out);
  }

  // 日常自动池：台湾/日本/新加坡。香港延迟低但晚高峰不稳，
  // 不进自动池，只保留在流媒体组和手动列表里
  // _B 后缀多为 Cloudflare 中转备用节点：延迟可能低但带宽受限，
  // 自动池里排到最后，只作兜底，不抢主力节点的位置
  function deprioritizeBackup(list) {
    var main = [], backup = [];
    list.forEach(function (n) {
      (/_B\d*$/.test(n) ? backup : main).push(n);
    });
    return main.concat(backup);
  }
  var autoPool = deprioritizeBackup(orderPreferred(nodesOf(["台湾", "日本", "新加坡"])));
  if (autoPool.length === 0) autoPool = deprioritizeBackup(orderPreferred(nodesOf(["香港", "美国"])));
  if (autoPool.length === 0) autoPool = names;
  // AI 池：避开香港（OpenAI、Claude 官方支持名单均无香港；台湾在名单内）
  // 可手动钉住单个节点保持 IP 稳定
  var aiPool = deprioritizeBackup(orderPreferred(nodesOf(["台湾", "日本", "新加坡", "美国", "韩国", "英国", "瑞士"])));
  if (aiPool.length === 0) aiPool = names;

  var testUrl = "https://www.gstatic.com/generate_204";

  // ---- 策略组 ----
  var groups = [];
  groups.push({
    name: "节点选择", type: "select",
    // 地区组是自动测速组（节点超时会自动换同地区其他节点）；
    // 全部节点也列在后面，想手动钉住某个节点时选它
    proxies: uniq(["自动选择"].concat(regions.map(function (r) { return r.name; }))
      .concat(["DIRECT"]).concat(names))
  });
  groups.push({
    name: "AI专用", type: "select",
    // 默认地区组（台湾优先）：按延迟自动挑、节点死了自动换；
    // 想固定 IP 不跳就选 AI稳定，想钉死某个节点就选后面的单个节点
    proxies: uniq([regionGroup("台湾"), regionGroup("日本"), regionGroup("新加坡"),
      regionGroup("美国"), regionGroup("韩国"), regionGroup("英国"), regionGroup("瑞士"), "AI稳定"]
      .concat(aiPool).concat(["节点选择"]))
  });
  groups.push({
    name: "流媒体", type: "select",
    // 流媒体默认新加坡：实测稳定，台湾/日本次之，香港不稳降到后面
    proxies: uniq([regionGroup("新加坡"), regionGroup("台湾"), regionGroup("日本"),
      regionGroup("香港"), regionGroup("美国")].concat(["节点选择", "DIRECT"]))
  });
  groups.push({
    name: "Telegram", type: "select",
    proxies: uniq(["节点选择", regionGroup("新加坡"), regionGroup("日本"),
      regionGroup("香港"), regionGroup("美国"), "DIRECT"])
  });
  groups.push({
    name: "广告拦截", type: "select",
    proxies: OPTIONS.enableAdsBlock ? ["REJECT", "DIRECT"] : ["DIRECT", "REJECT"]
  });
  groups.push({ name: "兜底", type: "select", proxies: ["节点选择", "DIRECT"] });
  groups.push({
    name: "自动选择", type: "url-test", proxies: autoPool,
    url: testUrl, interval: OPTIONS.healthInterval, timeout: 3000, "expected-status": 204,
    tolerance: OPTIONS.tolerance, lazy: true, "max-failed-times": 2
  });
  // AI稳定：故障转移型，顺序即优先级。平时 IP 不跳，当前节点失效才切下一个
  groups.push({
    name: "AI稳定", type: "fallback", proxies: aiPool,
    url: testUrl, interval: 180, timeout: 3000, "expected-status": 204, lazy: true, "max-failed-times": 2
  });
  // 地区组用 url-test：当前节点超时/失效会自动切到同地区其他节点，
  // 不会像 select 组那样钉死在一个死节点上。lazy 表示用到才测速。
  regions.forEach(function (r) {
    groups.push({
      name: r.name, type: "url-test", proxies: r.nodes,
      url: testUrl, interval: 180, timeout: 3000, "expected-status": 204, tolerance: OPTIONS.tolerance,
      lazy: true, "max-failed-times": 2
    });
  });
  config["proxy-groups"] = groups;

  // ---- 远程规则集（MetaCubeX 维护，.mrs 二进制，每日更新，经代理下载）----
  function provider(file, behavior) {
    return {
      type: "http", behavior: behavior, format: "mrs", interval: 86400,
      proxy: "节点选择",
      url: "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/" + file,
      path: "./ruleset/" + file.split("/").pop()
    };
  }
  config["rule-providers"] = {
    "cn-domain": provider("geo/geosite/cn.mrs", "domain"),
    "cn-ip": provider("geo/geoip/cn.mrs", "ipcidr"),
    "ai": provider("geo/geosite/category-ai-!cn.mrs", "domain"),
    "ads": provider("geo/geosite/category-ads-all.mrs", "domain"),
    "telegram-domain": provider("geo/geosite/telegram.mrs", "domain"),
    "telegram-ip": provider("geo/geoip/telegram.mrs", "ipcidr")
  };

  // 保留服务商自己的直连规则：订阅域名通常排在规则第一条，
  // 更新订阅时要直连它，避免绕代理导致更新失败
  var origRules = config.rules || [];
  var keep = origRules.filter(function (r, i) {
    return /shunc|jiedddym/.test(r) ||
      (i === 0 && /^DOMAIN,[^,]+,DIRECT$/.test(r));
  }).map(function (r) {
    return r.replace(/,[^,]+$/, ",DIRECT");
  });

  // ---- 规则：自上而下匹配，MATCH 兜底走代理（黑名单模式，和原订阅一致）----
  var customRules = (OPTIONS.customDirect || []).map(function (d) {
    return "DOMAIN-SUFFIX," + d + ",DIRECT";
  }).concat((OPTIONS.customProxy || []).map(function (d) {
    return "DOMAIN-SUFFIX," + d + ",节点选择";
  }));

  var publicDnsRules = [
    "IP-CIDR,8.8.8.8/32," + OPTIONS.publicDnsPolicy + ",no-resolve",
    "IP-CIDR,8.8.4.4/32," + OPTIONS.publicDnsPolicy + ",no-resolve",
    "IP-CIDR,1.1.1.1/32," + OPTIONS.publicDnsPolicy + ",no-resolve",
    "IP-CIDR,1.0.0.1/32," + OPTIONS.publicDnsPolicy + ",no-resolve",
    "IP-CIDR,9.9.9.9/32," + OPTIONS.publicDnsPolicy + ",no-resolve"
  ];
  var dnsGuardRules = OPTIONS.preventDnsLeak ? [
    "AND,((DST-PORT,53),(NETWORK,udp)),REJECT",
    "AND,((DST-PORT,53),(NETWORK,tcp)),REJECT"
  ] : [];
  var quicRule = OPTIONS.blockQuic
    ? ["AND,((DST-PORT,443),(NETWORK,udp)),REJECT"] : [];

  config.rules = keep.concat(customRules).concat([
    // 局域网 / 内网后缀直连（TUN 模式下访问内网设备不绕代理）
    "DOMAIN-SUFFIX,lan,DIRECT",
    "DOMAIN-SUFFIX,local,DIRECT",
    "DOMAIN-SUFFIX,localhost,DIRECT",
    "DOMAIN-SUFFIX,internal,DIRECT",
    "DOMAIN-SUFFIX,home,DIRECT",
    "DOMAIN-SUFFIX,corp,DIRECT",
    "DOMAIN-SUFFIX,intra,DIRECT",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
    "IP-CIDR,198.18.0.0/16,DIRECT,no-resolve",
    "IP-CIDR6,::1/128,DIRECT,no-resolve",
    "IP-CIDR6,fc00::/7,DIRECT,no-resolve",
    "IP-CIDR6,fe80::/10,DIRECT,no-resolve",
    // NTP 对时直连，避免时间不准导致节点 TLS 失败
    "AND,((DST-PORT,123),(NETWORK,udp)),DIRECT"
    // 防 DNS 泄露规则在下面拼接：局域网 DNS 已在上面放行，
    // 其余明文 53 端口一律拦截，逼查询走内核的加密 DNS 分工
  ]).concat(publicDnsRules).concat(dnsGuardRules).concat([
    // 广告（可在「广告拦截」组一键关闭）
    "RULE-SET,ads,广告拦截",
    // AI：规则集 + 手写兜底，全部进 AI专用 组
    "DOMAIN-SUFFIX,openai.com,AI专用",
    "DOMAIN-SUFFIX,chatgpt.com,AI专用",
    "DOMAIN-SUFFIX,anthropic.com,AI专用",
    "DOMAIN-SUFFIX,claude.ai,AI专用",
    "DOMAIN-SUFFIX,gemini.google.com,AI专用",
    "DOMAIN,copilot.microsoft.com,AI专用",
    "RULE-SET,ai,AI专用",
    // Telegram
    "DOMAIN-SUFFIX,t.me,Telegram",
    "DOMAIN-SUFFIX,telegram.org,Telegram",
    "DOMAIN-SUFFIX,telegram.me,Telegram",
    "RULE-SET,telegram-domain,Telegram",
    "RULE-SET,telegram-ip,Telegram,no-resolve",
    // 流媒体
    "DOMAIN-SUFFIX,youtube.com,流媒体",
    "DOMAIN-SUFFIX,youtu.be,流媒体",
    "DOMAIN-SUFFIX,googlevideo.com,流媒体",
    "DOMAIN-SUFFIX,ytimg.com,流媒体",
    "DOMAIN-SUFFIX,netflix.com,流媒体",
    "DOMAIN-SUFFIX,nflxvideo.net,流媒体",
    "DOMAIN-SUFFIX,nflximg.net,流媒体",
    "DOMAIN-SUFFIX,disneyplus.com,流媒体",
    "DOMAIN-SUFFIX,max.com,流媒体",
    "DOMAIN-SUFFIX,hbomax.com,流媒体",
    "DOMAIN-SUFFIX,primevideo.com,流媒体",
    "DOMAIN-SUFFIX,hulu.com,流媒体",
    "DOMAIN-SUFFIX,twitch.tv,流媒体",
    "DOMAIN-SUFFIX,spotify.com,流媒体",
    "DOMAIN-SUFFIX,tiktok.com,流媒体",
    // 苹果：商店走代理，其余直连
    "DOMAIN-SUFFIX,apps.apple.com,节点选择",
    "DOMAIN-SUFFIX,itunes.apple.com,节点选择",
    "DOMAIN-SUFFIX,apple.com,DIRECT",
    "DOMAIN-SUFFIX,icloud.com,DIRECT",
    "DOMAIN-SUFFIX,icloud-content.com,DIRECT",
    "DOMAIN-SUFFIX,mzstatic.com,DIRECT",
    // 微软 / Office / 系统更新直连，省流量
    "DOMAIN-SUFFIX,microsoft.com,DIRECT",
    "DOMAIN-SUFFIX,microsoftonline.com,DIRECT",
    "DOMAIN-SUFFIX,office.com,DIRECT",
    "DOMAIN-SUFFIX,office365.com,DIRECT",
    "DOMAIN-SUFFIX,windows.com,DIRECT",
    "DOMAIN-SUFFIX,windowsupdate.com,DIRECT",
    "DOMAIN-SUFFIX,live.com,DIRECT",
    // Steam：商店/社区走代理，下载 CDN 直连不吃代理流量
    "DOMAIN-SUFFIX,steamcommunity.com,节点选择",
    "DOMAIN,store.steampowered.com,节点选择",
    "DOMAIN-SUFFIX,steamcontent.com,DIRECT",
    "DOMAIN-SUFFIX,steamcdn-a.akamaihd.net,DIRECT",
    // Google 服务（cn 域名也走代理，和原订阅一致）
    "DOMAIN-SUFFIX,googleapis.cn,节点选择",
    "DOMAIN-SUFFIX,google.com,节点选择",
    "DOMAIN-SUFFIX,gstatic.com,节点选择",
    // 国内大站手写兜底（规则集下载失败时也不至于全走代理）
    "DOMAIN-SUFFIX,cn,DIRECT",
    "DOMAIN-SUFFIX,qq.com,DIRECT",
    "DOMAIN-SUFFIX,weixin.com,DIRECT",
    "DOMAIN-SUFFIX,wechat.com,DIRECT",
    "DOMAIN-SUFFIX,bilibili.com,DIRECT",
    "DOMAIN-SUFFIX,hdslb.com,DIRECT",
    "DOMAIN-SUFFIX,taobao.com,DIRECT",
    "DOMAIN-SUFFIX,tmall.com,DIRECT",
    "DOMAIN-SUFFIX,jd.com,DIRECT",
    "DOMAIN-SUFFIX,baidu.com,DIRECT",
    "DOMAIN-SUFFIX,alipay.com,DIRECT",
    "DOMAIN-SUFFIX,163.com,DIRECT",
    "DOMAIN-SUFFIX,zhihu.com,DIRECT",
    "DOMAIN-SUFFIX,douyin.com,DIRECT",
    "DOMAIN-SUFFIX,bytedance.com,DIRECT",
    // 国内域名 / 国内 IP 直连（规则集每日自动更新）
    "RULE-SET,cn-domain,DIRECT",
    "RULE-SET,cn-ip,DIRECT,no-resolve",
    "GEOIP,CN,DIRECT"
  ]).concat(quicRule).concat([
    // 其余全部走代理（可在「兜底」组切直连）
    "MATCH,兜底"
  ]);

  // ---- DNS：respect-rules 分流解析，保留服务商私有 DNS 策略与 hosts ----
  var dns = config.dns || {};
  var oldPolicy = dns["nameserver-policy"] || {};
  var oldFilter = dns["fake-ip-filter"] || [];
  config.dns = {
    enable: true,
    ipv6: false,
    "enhanced-mode": "fake-ip",
    "fake-ip-range": dns["fake-ip-range"] || "198.18.0.1/16",
    "respect-rules": true,
    "default-nameserver": dns["default-nameserver"] || ["223.5.5.5", "119.29.29.29"],
    // 解析节点域名：直连国内 DNS，避免鸡生蛋
    "proxy-server-nameserver": ["223.5.5.5", "119.29.29.29"],
    // 国外域名：经代理用 Cloudflare/Google DoH，不再先问国内 DNS
    nameserver: [
      "https://1.1.1.1/dns-query#节点选择",
      "https://8.8.8.8/dns-query#节点选择"
    ],
    // 国内域名：直连国内 DoH，拿到就近 CDN
    "direct-nameserver": [
      "https://doh.pub/dns-query#DIRECT",
      "https://dns.alidns.com/dns-query#DIRECT"
    ],
    "nameserver-policy": oldPolicy,
    "fake-ip-filter": uniq(oldFilter.concat([
      "*.internal", "*.home", "*.corp", "*.intra",
      "+.ntp.org", "time.windows.com", "time.apple.com",
      "+.push.apple.com", "connectivitycheck.gstatic.com",
      "captive.apple.com"
    ])),
    "use-hosts": true,
    "use-system-hosts": true
  };

  // ---- 嗅探：纯 IP 流量（Telegram、游戏等）也能按域名分流 ----
  config.sniffer = {
    enable: true,
    "force-dns-mapping": true,
    "parse-pure-ip": true,
    "override-destination": false,
    sniff: {
      HTTP: { ports: [80, "8080-8880"] },
      TLS: { ports: [443, 8443] },
      QUIC: { ports: [443, 8443] }
    },
    "skip-domain": ["+.push.apple.com"]
  };

  // ---- TUN DNS 劫持：系统/App 发往任意 DNS 服务器的 53 端口查询，
  // 全部被内核接管，按上面的加密 DNS 分工应答，不给明文泄露留口子。
  // TUN 本身的开关在 FlClash 界面里，脚本只能预置劫持参数。
  if (OPTIONS.preventDnsLeak) {
    config.tun = config.tun || {};
    config.tun["dns-hijack"] = ["any:53", "tcp://any:53"];
  }

  // ---- 基础项 ----
  config.mode = "rule";
  config.ipv6 = false;
  config["allow-lan"] = OPTIONS.allowLan;
  config["bind-address"] = OPTIONS.allowLan ? "*" : "127.0.0.1";
  config["log-level"] = "warning";
  config["unified-delay"] = true;
  config["tcp-concurrent"] = true;
  // 长连接保活：减少 NAT 空闲回收导致的假死/超时断开
  config["keep-alive-interval"] = 30;
  config.profile = { "store-selected": true, "store-fake-ip": true };
  // 控制接口交还 FlClash 管理，去掉订阅里无密钥的 external-controller
  delete config["external-controller"];
  delete config.secret;

  return config;
}
