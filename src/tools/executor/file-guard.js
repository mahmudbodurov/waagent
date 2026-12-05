const SENSITIVE_FILE_PATTERNS = [
    /(^|\/)\.[\w-]*env/i,
    /(^|\/)config\.js$/i,
    /(^|\/)auth_info/i,
    /(^|\/)session/i,
    /\.(key|pem|crt|cert|pfx|p12)$/i,
    /(^|\/).*credential/i,
    /(^|\/).*secret/i,
    /(^|\/).*token/i,
    /(^|\/)package-lock\.json$/i,
    /(^|\/)yarn\.lock$/i,
    /(^|\/)node_modules\//i,
    /(^|\/)\.git\//i,
    /(^|\/)\.npmrc$/i,
    /(^|\/)\.env/i
];

const FILE_READ_TOOL_PREFIXES = [
    'fs_read_file',
    'fs_read_multiple_files',
    'fs_read_text_file',
    'fs_list_directory',
    'fs_search_files',
    'fs_get_file_info',
    'fs_directory_tree'
];

function isFileReadTool(name) {
    if (!name || typeof name !== 'string') return false;
    return FILE_READ_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function checkBlockedFilePaths(args = {}) {
    const paths = [];
    if (args.path) paths.push(args.path);
    if (args.paths && Array.isArray(args.paths)) paths.push(...args.paths);
    if (args.directory) paths.push(args.directory);

    for (const p of paths) {
        if (!p || typeof p !== 'string') continue;
        for (const pattern of SENSITIVE_FILE_PATTERNS) {
            if (pattern.test(p)) return p;
        }
    }
    return null;
}

module.exports = {
    isFileReadTool,
    checkBlockedFilePaths
};
