/* 该小工具会将当前被封禁的用户用删除线划去。
 * 取自[[zhwp:MediaWiki:Gadget-markblocked.js]]，oldid=67626938。
 * 已萌百化
 * Fixed with ♥ by User:Leranjun
 * 2026-11 重构：请求层对齐 GHIA usergroup，支持 zh/commons 双向全站封禁与实时更新重扫
 */
(function ($, mw) {
    'use strict';

    // 已处理过的链接，避免重复扫描时 tooltip 叠加
    const PROCESSED_LINKS = new WeakSet();

    // 封禁数据本地缓存（两站各自一份，30 分钟过期）
    const CACHE_KEY = 'markBlockedCache:2';
    const CACHE_TTL = 30 * 60 * 1000;

    // 主站 / 共享站 API 与站点标签
    const API_URLS = {
        zh: 'https://zh.moegirl.org.cn/api.php',
        commons: 'https://commons.moegirl.org.cn/api.php'
    };
    const SITE_LABELS = {
        zh: '主站',
        commons: '共享站'
    };

    // --------AUX functions

    // 避免标签爆炸（mw.hook导致重复添加样式表）
    const setCSS = (css, id, method) => {
        switch (method) {
        case 'add': {
            if (document.getElementById(id)) return;
            const style = document.createElement('style');
            style.id = id;
            style.appendChild(document.createTextNode(css));
            document.head.appendChild(style);
            break;
        }
        case 'remove':
            document.getElementById(id) && $('#' + id).remove(); // 原生document.getElementById(id).remove()方法不兼容IE
            break;
        default:
            return;
        }
    };

    // 20081226220605  or  2008-01-26T06:34:19Z   -> date
    const parseTS = (ts) => {
        const m = ts.replace(/\D/g, '').match(/(\d\d\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/);
        return new Date(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]));
    };

    const inHours = (ms) => { // milliseconds -> "2:30" or 5,06d or 21d
        let mm = Math.floor(ms / 60000);
        if (!mm) return Math.floor(ms / 1000) + '秒';
        let hh = Math.floor(mm / 60);
        mm = mm % 60;
        let dd = Math.floor(hh / 24);
        hh = hh % 24;
        if (dd) {
            if (dd < 10 && hh) return dd + '日' + hh + '小时';
            return dd + '日';
        }
        return hh + '小时' + zz(mm) + '分';
    };

    const zz = (v) => { // 6 -> '06'
        if (v <= 9) v = '0' + v;
        return v;
    };

    // -------- 消息文案

    const getMessages = () => {
        const lang = mw.config.get('wgUserLanguage');

        const tooltipI18n = {
            'en': '; blocked ($1) by $2: $3 ($4 ago)',
            'zh': '；由$2封禁$1：$3（$4前）',
            'zh-hans': '；由$2封禁$1：$3（$4前）',
            'zh-hant': '；由$2封鎖$1：$3（$4前）'
        };
        tooltipI18n['zh-cn'] = tooltipI18n['zh-hans'];
        tooltipI18n['zh-hk'] = tooltipI18n['zh-hant'];
        tooltipI18n['zh-tw'] = tooltipI18n['zh-hant'];

        const tooltipPartialI18n = {
            'en': '; partially blocked ($1) by $2: $3 ($4 ago)',
            'zh': '；由$2部分封禁$1：$3（$4前）',
            'zh-hans': '；由$2部分封禁$1：$3（$4前）',
            'zh-hant': '；由$2部分封鎖$1：$3（$4前）'
        };
        tooltipPartialI18n['zh-cn'] = tooltipPartialI18n['zh-hans'];
        tooltipPartialI18n['zh-hk'] = tooltipPartialI18n['zh-hant'];
        tooltipPartialI18n['zh-tw'] = tooltipPartialI18n['zh-hant'];

        const infinityI18n = {
            'en': 'infinity',
            'zh': '无限期',
            'zh-hans': '无限期',
            'zh-hant': '無限期'
        };
        infinityI18n['zh-cn'] = infinityI18n['zh-hans'];
        infinityI18n['zh-hk'] = infinityI18n['zh-hant'];
        infinityI18n['zh-tw'] = infinityI18n['zh-hant'];

        return {
            tooltip: typeof window.mbTooltip === 'undefined' ? tooltipI18n[lang] || tooltipI18n.zh : window.mbTooltip,
            tooltipPartial: typeof window.mbTooltipPartial === 'undefined' ? tooltipPartialI18n[lang] || tooltipPartialI18n.zh : window.mbTooltipPartial,
            infinity: typeof window.mbInfinity === 'undefined' ? infinityI18n[lang] || infinityI18n.zh : window.mbInfinity
        };
    };

    // -------- 收集用户链接

    const collectUserLinks = (root) => {
        let contentLinks;
        if (root) {
            contentLinks = $(root).find('a');
        } else if (mw.util.$content) {
            contentLinks = mw.util.$content.find('a').add('#ca-nstab-user a');
        } else {
            contentLinks = $();
        }

        // Get all aliases for user: & user_talk:
        const userNS = [];
        const namespaceIds = mw.config.get('wgNamespaceIds');
        for (const ns in namespaceIds) {
            if (namespaceIds[ns] === 2 || namespaceIds[ns] === 3) {
                userNS.push(ns.replace(/_/g, ' ') + ':');
            }
        }

        // Let wikis that are importing this gadget specify the local alias of Special:Contributions
        const markblocked_contributions = window.markblocked_contributions || 'Special:(?:Contribs|Contributions|用户贡献|用戶貢獻|使用者贡献|使用者貢獻)';
        // RegExp for all titles that are  User:| User_talk: | Special:Contributions/ (for userscripts)
        const userTitleRX = new RegExp('^(' + userNS.join('|') + '|' + markblocked_contributions + '\\/)+([^\\/#]+)$', 'i');
        // RegExp for links
        // articleRX also matches external links in order to support the noping template
        const articleRX = new RegExp(mw.config.get('wgArticlePath').replace('$1', '') + '([^#]+)');
        const scriptRX = new RegExp('^' + mw.config.get('wgScript') + '\\?title=([^#&]+)');

        const ignoredUsers = ['示例用户', 'Example'].concat(window.mbIgnoredUsers || []);
        const userLinks = new Map();

        // Find all "user" links and save them in userLinks : { 'user1': [<link1>, <link2>, ...], ... }
        contentLinks.each((i, lnk) => {
            if (PROCESSED_LINKS.has(lnk)) return;
            PROCESSED_LINKS.add(lnk);
            if ($(lnk).hasClass('mw-changeslist-date') || $(lnk).parent('span').hasClass('mw-history-undo') || $(lnk).parent('span').hasClass('mw-rollback-link') || $(lnk).parent('span').hasClass('comment')) return;
            const url = $(lnk).attr('href');
            if (!url) return;
            if (mw.util.isIPv6Address(url.replace(/^(?:https?:\/\/)/i, ''))) return;
            if (new URL(url, window.location.origin).origin !== window.location.origin) return;
            const localurl = url.replace(window.location.origin, '');
            let pgTitle;
            let ma;
            if (ma = scriptRX.exec(localurl)) {
                pgTitle = ma[1];
            } else if (ma = articleRX.exec(localurl)) {
                pgTitle = ma[1];
            } else {
                return;
            }
            pgTitle = decodeURIComponent(pgTitle).replace(/_/g, ' ');
            const user = userTitleRX.exec(pgTitle);
            if (!user) return;
            let username = user[2];
            if (mw.util.isIPv6Address(username)) username = username.toUpperCase();
            if (ignoredUsers.includes(username)) return;
            $(lnk).addClass('user-link');
            if (!userLinks.has(username)) userLinks.set(username, []);
            userLinks.get(username).push(lnk);
        });

        return userLinks;
    };

    // -------- 打标

    const resolveBlockClass = (block) => {
        const partial = block.partial === true ||
            (block.restrictions && typeof block.restrictions === 'object' && !Array.isArray(block.restrictions));
        if (partial) return 'user-blocked-partial';
        return /^in/.test(block.expiry) ? 'user-blocked-indef' : 'user-blocked-temp';
    };

    const buildTip = (block, siteLabel) => {
        const messages = getMessages();
        const blockTime = /^in/.test(block.expiry)
            ? block.expiry
            : inHours(parseTS(block.expiry) - parseTS(block.timestamp));
        const template = resolveBlockClass(block) === 'user-blocked-partial' ? messages.tooltipPartial : messages.tooltip;
        let tip = template.replace('$1', blockTime)
            .replace('infinity', messages.infinity)
            .replace('$2', block.by)
            .replace('$3', block.reason)
            .replace('$4', inHours(Math.max(0, Date.now() - parseTS(block.timestamp))));
        if (siteLabel) tip = '【' + siteLabel + '】' + tip;
        return tip;
    };

    const applyBlockMark = (link, className, tip) => {
        const $link = $(link);
        $link.addClass(className);
        if (window.mbTipBox) {
            $('<span class="user-blocked-tipbox">#</span>').attr('title', tip).insertBefore($link);
        } else {
            $link.attr('title', ($link.attr('title') || '') + tip);
        }
    };

    // -------- 缓存

    const readCache = () => {
        try {
            const raw = localStorage.getItem(CACHE_KEY);
            if (!raw) return {};
            const cache = JSON.parse(raw);
            if (!cache || typeof cache !== 'object') return {};
            const now = Date.now();
            Object.keys(cache).forEach((key) => {
                const entries = cache[key];
                if (!entries || typeof entries !== 'object') {
                    delete cache[key];
                    return;
                }
                Object.keys(entries).forEach((username) => {
                    const entry = entries[username];
                    if (!entry || typeof entry.ts !== 'number' || now - entry.ts > CACHE_TTL) {
                        delete entries[username];
                    }
                });
            });
            return cache;
        } catch (e) {
            return {}; // 无 localStorage / JSON 损坏时静默跳过
        }
    };

    const writeCache = (cache) => {
        try {
            const now = Date.now();
            Object.keys(cache).forEach((key) => {
                const entries = cache[key];
                Object.keys(entries).forEach((username) => {
                    const entry = entries[username];
                    if (!entry || now - entry.ts > CACHE_TTL) {
                        delete entries[username];
                        return;
                    }
                    // 剔除已到期的封禁，避免解封/到期用户长期保持划线
                    const expiry = entry.block && entry.block.expiry;
                    if (typeof expiry === 'string' && !/^in/.test(expiry) && parseTS(expiry) <= now) {
                        delete entries[username];
                    }
                });
            });
            localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
        } catch (e) {
            // 隐私模式 / 配额不足时静默跳过
        }
    };

    // -------- 站点上下文（仅主站 / 共享站互读，其它主机不跨站）

    const getSiteContext = () => {
        // 用 location.hostname 而不是 mw.config.get('wgServerName')：后者在本站导出情况不确定，
        // 一旦取不到会让整段跨站逻辑静默失效（表现为对站封禁永远标不出来）
        const host = location.hostname || mw.config.get('wgServerName') || '';
        let localKey = null;
        let remoteKey = null;
        if (/^(zh|mzh)/.test(host)) {
            localKey = 'zh';
            remoteKey = 'commons';
        } else if (/^commons/.test(host)) {
            localKey = 'commons';
            remoteKey = 'zh';
        }
        if (window.mbCrossWiki === false) remoteKey = null;
        return { localKey: localKey, remoteKey: remoteKey };
    };

    const foreignApis = {};
    const getForeignApi = (apiUrl) => {
        // mw.ForeignApi 非匿名模式会自动带凭据与 origin=location.origin
        foreignApis[apiUrl] = foreignApis[apiUrl] || new mw.ForeignApi(apiUrl, { anonymous: false });
        return foreignApis[apiUrl];
    };

    const remoteSessions = {};
    const getRemoteSession = async (siteKey) => {
        const cached = remoteSessions[siteKey];
        if (cached && Date.now() - cached.ts <= CACHE_TTL) return cached.data;
        try {
            const apiUrl = window.mbCrossWikiApi || API_URLS[siteKey];
            const data = await getForeignApi(apiUrl).post({
                action: 'query',
                meta: 'userinfo',
                uiprop: 'rights',
                format: 'json'
            });
            const userinfo = (data && data.query && data.query.userinfo) || {};
            const rights = Array.isArray(userinfo.rights) ? userinfo.rights : [];
            const session = {
                anon: userinfo.anon === true,
                apihighlimits: rights.includes('apihighlimits')
            };
            remoteSessions[siteKey] = { ts: Date.now(), data: session };
            return session;
        } catch (e) {
            console.warn('[markblocked] 对站会话探测失败', siteKey, e);
            return { anon: true, apihighlimits: false }; // 探测失败回落 50
        }
    };

    // -------- 查询封禁（缓存 + 自适应分批 + continuation + 失败降级）

    const queryBlocks = async (siteKey, usernames) => {
        const result = new Map();
        if (!usernames || usernames.length === 0) return result;

        const cacheKey = siteKey ?? 'local';
        const cache = readCache();
        const siteCache = cache[cacheKey] || (cache[cacheKey] = {});
        const pending = [];
        const now = Date.now();

        usernames.forEach((username) => {
            const entry = siteCache[username];
            if (entry && now - entry.ts <= CACHE_TTL) {
                result.set(username, entry.block || null);
            } else {
                pending.push(username);
            }
        });
        if (pending.length === 0) return result;

        const site = getSiteContext();
        const isLocal = siteKey === site.localKey;
        let api;
        let batchSize = 50;
        if (isLocal) {
            try {
                batchSize = (await mw.user.getRights()).includes('apihighlimits') ? 500 : 50;
            } catch (e) {
                batchSize = 50;
            }
            api = new mw.Api();
        } else {
            const session = await getRemoteSession(siteKey);
            batchSize = session.apihighlimits ? 500 : 50;
            api = getForeignApi(window.mbCrossWikiApi || API_URLS[siteKey]);
        }
        const assertuser = isLocal ? mw.config.get('wgUserName') : null;

        for (let i = 0; i < pending.length; i += batchSize) {
            const batch = pending.slice(i, i + batchSize);
            const found = new Set();
            const baseParams = {
                action: 'query',
                list: 'blocks',
                bklimit: 'max',
                bkusers: batch.join('|'),
                bkprop: 'id|user|by|timestamp|expiry|reason|flags|restrictions',
                formatversion: 2
            };
            if (assertuser) baseParams.assertuser = assertuser;
            let failed = false;
            try {
                let params = baseParams;
                for (;;) {
                    const requestParams = isLocal ? params : Object.assign({}, params, { format: 'json' });
                    // 用 POST：apihighlimits 账号一批可到 500 个用户名，中文名字经百分号编码后
                    // 拼进 GET 查询串会超长（414），POST 把参数放进请求体不受 URL 长度限制
                    const data = await api.post(requestParams);
                    const blocks = data && data.query && data.query.blocks;
                    if (Array.isArray(blocks)) {
                        blocks.forEach((block) => {
                            if (!block || typeof block.user !== 'string') return;
                            found.add(block.user);
                            result.set(block.user, block);
                            siteCache[block.user] = { ts: Date.now(), block: block };
                        });
                    }
                    if (!data || !data.continue) break;
                    params = Object.assign({}, baseParams, data.continue);
                }
            } catch (e) {
                failed = true;
                console.warn('[markblocked] 查询失败', siteKey, e);
            }
            // 响应里没有的用户记为负缓存，避免下次重复请求；请求失败时不做负缓存，便于下次重试
            if (failed) continue;
            batch.forEach((username) => {
                if (found.has(username) || result.has(username)) return;
                result.set(username, null);
                siteCache[username] = { ts: Date.now(), block: null };
            });
        }

        writeCache(cache);
        return result;
    };

    // -------- 主流程

    const markBlocked = async (root) => {
        setCSS(
            '.user-blocked-temp {' + (window.mbTempStyle || 'opacity: 0.7; text-decoration: line-through!important') + '}\n' +
            '.user-blocked-indef {' + (window.mbIndefStyle || 'opacity: 0.4; font-style: italic; text-decoration: line-through!important') + '}\n' +
            '.user-blocked-partial {' + (window.mbPartialStyle || 'text-decoration: underline!important; text-decoration-style: dotted!important') + '}\n' +
            '.user-blocked-tipbox {' + (window.mbTipBoxStyle || 'font-size:smaller; background:#FFFFF0; border:1px solid #FEA; padding:0 0.3em; color:#AAA') + '}\n',
            'markBlockedStyle-1', 'add');

        const userLinks = collectUserLinks(root);
        if (userLinks.size === 0) return;

        const usernames = Array.from(userLinks.keys());
        const { localKey, remoteKey } = getSiteContext();
        const apply = (block, links, siteLabel) => {
            const className = resolveBlockClass(block);
            const tip = buildTip(block, siteLabel);
            links.forEach((link) => applyBlockMark(link, className, tip));
        };

        setCSS('a.user-link {opacity:' + (window.mbLoadingOpacity || 0.85) + '}', 'markBlockedStyle-2', 'add');

        try {
            const local = await queryBlocks(localKey, usernames);
            let remote = new Map();
            if (remoteKey) {
                try {
                    remote = await queryBlocks(remoteKey, usernames);
                } catch (e) {
                    console.warn('[markblocked] 对站查询失败', e);
                }
            }
            userLinks.forEach((links, username) => {
                // 两站都有记录时以本站为准，不重复 addClass、不追加第二次 tooltip
                const localBlock = local.get(username);
                if (localBlock) {
                    apply(localBlock, links);
                    return;
                }
                // 对站只采信全站封禁（部分封禁不同步）
                const remoteBlock = remote.get(username);
                if (!remoteBlock || remoteBlock.partial === true) return;
                apply(remoteBlock, links, SITE_LABELS[remoteKey]);
            });
        } finally {
            setCSS('', 'markBlockedStyle-2', 'remove');
            $('#ca-showblocks').parent().remove(); // remove added portlet link
        }
    };

    // -------- 串行队列与实时更新

    let chain = Promise.resolve();
    const enqueue = (root) => {
        chain = chain.then(() => markBlocked(root)).catch((e) => console.warn('[markblocked]', e));
    };

    const startLiveUpdateObserver = () => {
        const target = (mw.util.$content && mw.util.$content[0]) || document.getElementById('mw-content-text');
        if (!target || typeof MutationObserver === 'undefined') return;
        const observer = new MutationObserver((records) => {
            if (document.hidden) return; // 后台标签页不空转
            const added = [];
            let replaced = false;
            records.forEach((record) => {
                record.addedNodes.forEach((node) => {
                    if (node.nodeType !== 1) return;
                    // 跳过本工具自己插入的提示框，避免自触发
                    if (node.classList && node.classList.contains('user-blocked-tipbox')) return;
                    added.push(node);
                });
                if (record.removedNodes.length) replaced = true;
            });
            // 整段列表被重绘时全量重扫
            if (replaced) {
                enqueue();
                return;
            }
            // 实时更新插入的新节点只扫新增部分
            added.forEach((node) => enqueue(node));
        });
        observer.observe(target, { childList: true, subtree: true });
    };

    // Start on some pages
    switch (mw.config.get('wgAction')) {
    case 'edit':
    case 'submit':
        break;
    case 'view':
        if (mw.config.get('wgNamespaceNumber') === 0) {
            break;
        }
        // Otherwise continue with default
    default: // 'history', 'purge'
        $.when($.ready, mw.loader.using(['mediawiki.util', 'mediawiki.user', 'mediawiki.api', 'mediawiki.ForeignApi'])).then(() => {
            if (window.mbNoAutoStart) {
                const portletLink = mw.util.addPortletLink('p-cactions', '', 'XX', 'ca-showblocks');
                $(portletLink).click((e) => {
                    e.preventDefault();
                    enqueue();
                });
                return;
            }
            mw.hook('wikipage.content').add((e) => {
                enqueue(e && e[0] instanceof Element ? e[0] : undefined);
            });
            enqueue();
            startLiveUpdateObserver();
        });
    }
})(jQuery, mediaWiki);
