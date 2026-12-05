const fs = require('fs');
const {MCP_REGISTRY_PATH} = require('../config');

let registry = {servers: []};

const MCP_REGISTRY_EXAMPLE_PATH = './mcp-registry.example.json';

function loadMcpRegistry() {
    try {
        const source = fs.existsSync(MCP_REGISTRY_PATH)
            ? MCP_REGISTRY_PATH
            : fs.existsSync(MCP_REGISTRY_EXAMPLE_PATH)
              ? MCP_REGISTRY_EXAMPLE_PATH
              : null;
        if (source) {
            const data = fs.readFileSync(source, 'utf8');
            registry = JSON.parse(data);
            if (!registry.servers) registry.servers = [];
        }
    } catch (err) {
        console.error(`[MCP] Failed to load registry: ${err.message}`);
    }
    return registry.servers || [];
}

function saveMcpRegistry() {
    try {
        fs.writeFileSync(MCP_REGISTRY_PATH, JSON.stringify(registry, null, 2));
    } catch (err) {
        console.error(`[MCP] Failed to save registry: ${err.message}`);
    }
}

function addServerToRegistry(name, command, args, experts) {
    const servers = registry.servers || [];
    const existing = servers.findIndex((s) => s.name === name);
    const serverConfig = {
        name,
        command,
        args: args || [],
        enabled: true,
        experts: experts || []
    };
    if (existing >= 0) {
        servers[existing] = serverConfig;
    } else {
        servers.push(serverConfig);
    }
    registry.servers = servers;
    saveMcpRegistry();
}

function removeServerFromRegistry(name) {
    registry.servers = (registry.servers || []).filter((s) => s.name !== name);
    saveMcpRegistry();
}

function getServerConfig(name) {
    return (registry.servers || []).find((s) => s.name === name);
}

function updateServerEnabled(name, enabled) {
    const server = (registry.servers || []).find((s) => s.name === name);
    if (server) {
        server.enabled = enabled;
        saveMcpRegistry();
    }
}

module.exports = {
    loadMcpRegistry,
    saveMcpRegistry,
    addServerToRegistry,
    removeServerFromRegistry,
    getServerConfig,
    updateServerEnabled
};
