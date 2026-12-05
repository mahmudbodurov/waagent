const {isOwnerNumber} = require('../../config');
const {SelfDevManager} = require('../../self-dev-manager');
const {logger} = require('../../logger');

const selfDevManager = new SelfDevManager({logger});

function formatKernelState(state) {
    if (!state) return 'No kernel release state recorded yet.';
    return [
        `Status: ${state.status}`,
        `Stable: ${state.stableCommit || 'unknown'}`,
        `Previous stable: ${state.previousStableCommit || 'none'}`,
        `Dev: ${state.devCommit || 'none'}`,
        `Health: ${state.healthResult || 'unknown'}`,
        `Failure: ${state.failureReason || 'none'}`
    ].join('\n');
}

async function maybeHandleKernelCommand(sock, jid, msg, text, cmd, sender) {
    if (!cmd.startsWith('!bot kernel')) return false;
    if (!isOwnerNumber(sender)) {
        await sock.sendMessage(jid, {text: '⛔ Owner only.'}, {quoted: msg});
        return true;
    }
    const actionText = text.replace(/^!bot\s+kernel\s*/i, '').trim();
    const action = actionText.split(/\s+/)[0]?.toLowerCase() || 'status';
    try {
        if (!actionText || action === 'status') {
            const state = selfDevManager.getStatus() || {
                stableCommit: await selfDevManager.getStableCommit(),
                status: 'stable',
                healthResult: 'current checkout'
            };
            await sock.sendMessage(
                jid,
                {text: `🧬 Kernel status\n${formatKernelState(state)}`},
                {quoted: msg}
            );
            return true;
        }
        if (action === 'reset-dev') {
            const state = await selfDevManager.resetDevWorktree();
            await sock.sendMessage(
                jid,
                {text: `🧬 Dev kernel reset\n${formatKernelState(state)}`},
                {quoted: msg}
            );
            return true;
        }
        if (action === 'promote') {
            const state = await selfDevManager.promoteCurrentDev();
            await sock.sendMessage(
                jid,
                {text: `🧬 Dev kernel promoted\n${formatKernelState(state)}`},
                {quoted: msg}
            );
            return true;
        }
        if (action === 'rollback') {
            const state = await selfDevManager.rollback();
            await sock.sendMessage(
                jid,
                {text: `🧬 Stable kernel rolled back\n${formatKernelState(state)}`},
                {quoted: msg}
            );
            return true;
        }
        if (action === 'develop') {
            const goal = actionText.replace(/^develop\s*/i, '').trim();
            if (!goal) {
                await sock.sendMessage(
                    jid,
                    {text: '⚠️ Use: !bot kernel develop <goal>'},
                    {quoted: msg}
                );
                return true;
            }
            await sock.sendMessage(
                jid,
                {
                    text: '🧬 Starting self-development cycle. Stable stays online while dev is edited and validated.'
                },
                {quoted: msg}
            );
            const state = await selfDevManager.develop(goal);
            await sock.sendMessage(
                jid,
                {text: `🧬 Self-development cycle finished\n${formatKernelState(state)}`},
                {quoted: msg}
            );
            return true;
        }
        await sock.sendMessage(
            jid,
            {
                text:
                    '⚠️ Kernel commands:\n' +
                    '!bot kernel status\n' +
                    '!bot kernel develop <goal>\n' +
                    '!bot kernel promote\n' +
                    '!bot kernel rollback\n' +
                    '!bot kernel reset-dev'
            },
            {quoted: msg}
        );
        return true;
    } catch (err) {
        logger.error(`[KERNEL] Command failed: ${err.message}`);
        await sock.sendMessage(
            jid,
            {text: `❌ Kernel command failed: ${err.message}`},
            {quoted: msg}
        );
        return true;
    }
}

module.exports = {selfDevManager, formatKernelState, maybeHandleKernelCommand};
