const {spawn} = require('child_process');

function stripAnsi(text) {
    return String(text || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function cleanCliOutput(text) {
    return stripAnsi(text)
        .split('\n')
        .filter((line) => {
            const trimmed = line.trim();
            if (!trimmed) return false;
            if (/^warning:/i.test(trimmed)) return false;
            if (/^error:.*could not update path/i.test(trimmed)) return false;
            if (/YOLO mode/i.test(trimmed)) return false;
            if (/Falling back/i.test(trimmed)) return false;
            return true;
        })
        .join('\n')
        .trim();
}

function runCliCommand(command, args, input, options = {}) {
    const timeoutMs = Math.max(Number(options.timeoutMs || 180000), 1000);
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: options.cwd || process.cwd(),
            env: {...process.env, ...(options.env || {})},
            stdio: ['pipe', 'pipe', 'pipe']
        });

        let stdout = '';
        let stderr = '';
        let settled = false;
        const timeout = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill('SIGTERM');
            reject(new Error(`${command} timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        child.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });
        child.on('error', (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            reject(error);
        });
        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            const cleanedStdout = cleanCliOutput(stdout);
            const cleanedStderr = cleanCliOutput(stderr);
            if (code !== 0) {
                const detail = cleanedStderr || cleanedStdout || `exit code ${code}`;
                reject(new Error(`${command} failed: ${detail}`));
                return;
            }
            resolve({
                stdout: cleanedStdout,
                stderr: cleanedStderr,
                rawStdout: stdout,
                rawStderr: stderr
            });
        });

        child.stdin.end(input || '');
    });
}

module.exports = {
    cleanCliOutput,
    runCliCommand,
    stripAnsi
};
