/* 该小工具会将当前被封禁的用户用删除线划去。
 * 取自[[zhwp:MediaWiki:Gadget-markblocked.js]]，oldid=67626938。
 * 已萌百化
 * Fixed with ♥ by User:Leranjun
 */
(function ($, mw) {
    'use strict';

    // 已处理过的链接，避免重复扫描时 tooltip 叠加
    const PROCESSED_LINKS = new WeakSet();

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

    // -------- 旧版请求：$.post 并发取封禁列表（Task 2 替换为 queryBlocks）

    const fetchBlockList = (usernames) => new Promise((resolve) => {
        const blocks = [];
        const batches = [];
        for (let i = 0; i < usernames.length; i += 50) {
            batches.push(usernames.slice(i, i + 50));
        }
        let pending = batches.length;
        if (!pending) {
            resolve(blocks);
            return;
        }
        batches.forEach((batch) => {
            $.post(
                mw.util.wikiScript('api') + '?format=json&action=query', {
                    list: 'blocks',
                    bklimit: 100,
                    bkusers: batch.join('|'),
                    bkprop: 'user|by|timestamp|expiry|reason|restrictions'
                    // no need for 'id|flags'
                },
                (resp) => {
                    if (resp && resp.query && Array.isArray(resp.query.blocks)) {
                        resp.query.blocks.forEach((block) => blocks.push(block));
                    }
                }
            ).always(() => {
                if (--pending === 0) resolve(blocks);
            });
        });
    });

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
        setCSS('a.user-link {opacity:' + (window.mbLoadingOpacity || 0.85) + '}', 'markBlockedStyle-2', 'add');

        try {
            const blocks = await fetchBlockList(usernames);
            blocks.forEach((block) => {
                const links = userLinks.get(block.user);
                if (!links) return;
                const className = resolveBlockClass(block);
                const tip = buildTip(block);
                links.forEach((link) => applyBlockMark(link, className, tip));
            });
        } finally {
            setCSS('', 'markBlockedStyle-2', 'remove');
            $('#ca-showblocks').parent().remove(); // remove added portlet link
        }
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
        $.when($.ready, mw.loader.using('mediawiki.util')).then(() => {
            if (window.mbNoAutoStart) {
                const portletLink = mw.util.addPortletLink('p-cactions', '', 'XX', 'ca-showblocks');
                $(portletLink).click((e) => {
                    e.preventDefault();
                    markBlocked();
                });
            } else {
                mw.hook('wikipage.content').add((e) => {
                    if (e.attr('id') === 'mw-content-text') markBlocked();
                });
            }
        });
    }
})(jQuery, mediaWiki);
