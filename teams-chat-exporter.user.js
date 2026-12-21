// ==UserScript==
// @name         Microsoft Teams Chat Exporter
// @namespace    marcelofrau.teams-chat-exporter
// @version      1.0.0
// @description  Copia a conversa atual do Teams Web com timestamp, autor e mensagem.
// @author       marcelofrau
// @match        https://teams.cloud.microsoft/*
// @grant        GM_setClipboard
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const BUTTON_ID = 'teams-chat-exporter-button';
    const STATUS_ID = 'teams-chat-exporter-status';
    const WRAPPER_ID = 'teams-chat-exporter-wrapper';
    const MESSAGE_SELECTOR = '[data-tid="chat-pane-item"]';
    const SCROLLER_SELECTORS = [
        '[data-tid="message-pane-list-viewport"]',
        '[data-tid="message-pane-body"]',
        '[data-tid="message-pane-layout"]'
    ];

    GM_addStyle(`
        #${WRAPPER_ID} {
            position: fixed;
            right: 24px;
            bottom: 24px;
            z-index: 2147483647;
            display: flex;
            flex-direction: column;
            align-items: flex-end;
            gap: 8px;
            font-family: "Segoe UI", Arial, sans-serif;
        }
        #${BUTTON_ID} {
            border: 0;
            border-radius: 18px;
            padding: 9px 15px;
            color: #fff;
            background: #5b5fc7;
            box-shadow: 0 3px 12px rgba(0, 0, 0, .28);
            cursor: pointer;
            font-size: 13px;
            font-weight: 600;
        }
        #${BUTTON_ID}:hover { background: #4f52b2; }
        #${BUTTON_ID}:disabled { background: #8b8b8b; cursor: wait; }
        #${STATUS_ID} {
            display: none;
            max-width: 340px;
            padding: 7px 11px;
            border-radius: 8px;
            color: #fff;
            background: #242424;
            box-shadow: 0 2px 8px rgba(0, 0, 0, .25);
            font-size: 12px;
            white-space: pre-line;
        }
    `);

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function setStatus(text, timeoutMs = 0) {
        const status = document.getElementById(STATUS_ID);
        if (!status) return;
        status.textContent = text;
        status.style.display = text ? 'block' : 'none';
        if (timeoutMs) setTimeout(() => setStatus(''), timeoutMs);
    }

    function injectButton() {
        if (document.getElementById(BUTTON_ID) || !document.body) return;

        const wrapper = document.createElement('div');
        wrapper.id = WRAPPER_ID;

        const status = document.createElement('div');
        status.id = STATUS_ID;

        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.textContent = 'Copy chat';
        button.title = 'Copiar conversa atual com autor e timestamp';
        button.addEventListener('click', () => runExport(button));

        wrapper.append(status, button);
        document.body.appendChild(wrapper);
    }

    function parseDays() {
        const raw = window.prompt(
            'Quantos dias para trás deseja exportar?\n\n-1 = tudo que o Teams conseguir carregar\n0 = somente hoje\nN = hoje e os N dias anteriores',
            '7'
        );
        if (raw === null) return null;

        const days = Number(raw.trim());
        if (!Number.isInteger(days) || days < -1) {
            window.alert('Informe -1 ou um número inteiro maior ou igual a 0.');
            return null;
        }
        return days;
    }

    function startOfLocalDay(date = new Date()) {
        return new Date(date.getFullYear(), date.getMonth(), date.getDate());
    }

    function calculateCutoff(days) {
        if (days === -1) return null;
        const cutoff = startOfLocalDay();
        cutoff.setDate(cutoff.getDate() - days);
        return cutoff;
    }

    function findScroller() {
        for (const selector of SCROLLER_SELECTORS) {
            const element = document.querySelector(selector);
            if (element && element.scrollHeight > element.clientHeight) return element;
        }

        const message = document.querySelector(MESSAGE_SELECTOR);
        let parent = message?.parentElement;
        while (parent && parent !== document.body) {
            if (parent.scrollHeight > parent.clientHeight + 20) return parent;
            parent = parent.parentElement;
        }
        return null;
    }

    function cleanText(value) {
        return (value || '')
            .replace(/\u00a0/g, ' ')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n[ \t]+/g, '\n')
            .replace(/[ \t]{2,}/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function extractAuthor(item, message) {
        const author = item.querySelector('[data-tid="message-author-name"]')?.textContent;
        if (cleanText(author)) return cleanText(author);

        const heading = item.querySelector('[role="heading"]')?.textContent || '';
        const byMatch = heading.match(/\s+by\s+(.+)$/i);
        if (byMatch) return cleanText(byMatch[1]);

        const labelledBy = message?.getAttribute('aria-labelledby') || '';
        const authorId = labelledBy.split(/\s+/).find((id) => id.startsWith('author-'));
        return cleanText(authorId ? document.getElementById(authorId)?.textContent : '') || 'Unknown';
    }

    function extractMessageText(item, message) {
        const content =
            message?.querySelector('[id^="content-"]') ||
            item.querySelector('[id^="content-"]') ||
            message?.querySelector('[data-tid="message-content"]');

        if (!content) return '';

        const clone = content.cloneNode(true);
        clone.querySelectorAll(
            'button, [role="button"], [data-tid*="reaction"], [aria-label*="reaction" i], script, style'
        ).forEach((node) => node.remove());

        clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
        clone.querySelectorAll('p, li, pre, blockquote').forEach((node) => {
            if (!node.textContent.endsWith('\n')) node.append('\n');
        });

        return cleanText(clone.textContent);
    }

    function extractVisibleMessages(store) {
        let added = 0;
        let earliest = null;

        document.querySelectorAll(MESSAGE_SELECTOR).forEach((item) => {
            const message = item.querySelector('[data-tid="chat-pane-message"]');
            const timeElement = item.querySelector('time[datetime]');
            const iso = timeElement?.getAttribute('datetime');
            const date = iso ? new Date(iso) : null;
            if (!message || !date || Number.isNaN(date.getTime())) return;

            const text = extractMessageText(item, message);
            if (!text) return;

            const author = extractAuthor(item, message);
            const messageId = message.getAttribute('data-mid') || message.id || `${iso}|${author}|${text}`;

            if (!store.has(messageId)) {
                store.set(messageId, { date, author, text, messageId });
                added++;
            }
            if (!earliest || date < earliest) earliest = date;
        });

        return { added, earliest };
    }

    async function collectMessages(days) {
        const cutoff = calculateCutoff(days);
        const scroller = findScroller();
        const store = new Map();

        extractVisibleMessages(store);
        if (!scroller) return { messages: [...store.values()], cutoff, scrollerFound: false };

        let stableRounds = 0;
        let previousCount = -1;
        let previousScrollHeight = -1;
        const maxIterations = days === -1 ? 500 : 250;

        for (let iteration = 1; iteration <= maxIterations; iteration++) {
            const snapshot = extractVisibleMessages(store);
            const earliestLoaded = [...store.values()].reduce(
                (min, message) => !min || message.date < min ? message.date : min,
                null
            );

            setStatus(
                `Carregando histórico...\n${store.size} mensagens encontradas` +
                (earliestLoaded ? `\nMais antiga: ${formatTimestamp(earliestLoaded)}` : '')
            );

            if (cutoff && earliestLoaded && earliestLoaded < cutoff) break;

            const beforeTop = scroller.scrollTop;
            const step = Math.max(scroller.clientHeight * 0.85, 500);
            scroller.scrollTop = Math.max(0, beforeTop - step);
            scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
            await sleep(700);

            extractVisibleMessages(store);

            const noGrowth = store.size === previousCount;
            const sameHeight = scroller.scrollHeight === previousScrollHeight;
            const atTop = scroller.scrollTop <= 1;
            stableRounds = noGrowth && sameHeight && atTop ? stableRounds + 1 : 0;

            previousCount = store.size;
            previousScrollHeight = scroller.scrollHeight;

            if (stableRounds >= 4) break;
            if (!snapshot.added && atTop) await sleep(600);
        }

        const messages = [...store.values()]
            .filter((message) => !cutoff || message.date >= cutoff)
            .sort((a, b) => a.date - b.date || a.messageId.localeCompare(b.messageId));

        return { messages, cutoff, scrollerFound: true };
    }

    function pad(value) {
        return String(value).padStart(2, '0');
    }

    function formatTimestamp(date) {
        return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${String(date.getFullYear()).slice(-2)} ` +
            `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function quoteMessage(text) {
        return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
    }

    function formatExport(messages) {
        return messages
            .map(({ date, author, text }) => `[${formatTimestamp(date)}] ${author}: ${quoteMessage(text)}`)
            .join('\n');
    }

    async function copyText(text) {
        if (typeof GM_setClipboard === 'function') {
            GM_setClipboard(text, 'text');
            return;
        }
        await navigator.clipboard.writeText(text);
    }

    async function runExport(button) {
        const days = parseDays();
        if (days === null) return;

        button.disabled = true;
        setStatus('Localizando a conversa atual...');

        try {
            const { messages, scrollerFound } = await collectMessages(days);
            if (!messages.length) {
                throw new Error('Nenhuma mensagem foi encontrada na conversa atual.');
            }

            const output = formatExport(messages);
            await copyText(output);

            const warning = scrollerFound ? '' : '\nAviso: o painel de rolagem não foi encontrado; copiei apenas mensagens visíveis.';
            setStatus(`Copiado: ${messages.length} mensagens, ${output.length} caracteres.${warning}`, 8000);
        } catch (error) {
            console.error('[Teams Chat Exporter]', error);
            setStatus(`Erro: ${error.message}`, 10000);
        } finally {
            button.disabled = false;
        }
    }

    const observer = new MutationObserver(injectButton);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    injectButton();
})();
