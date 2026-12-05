const {logger} = require('../logger');
const {withRetry} = require('../providers/resilience');

// Use dynamic imports for @modelcontextprotocol/sdk as it is ESM-only
let mcpSdk = null;

async function getMcpSdk() {
    if (mcpSdk) return mcpSdk;
    const {Client} = await import('@modelcontextprotocol/sdk/client/index.js');
    const {StdioClientTransport} = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const {SSEClientTransport} = await import('@modelcontextprotocol/sdk/client/sse.js');
    mcpSdk = {Client, StdioClientTransport, SSEClientTransport};
    return mcpSdk;
}

class McpServerProcess {
    constructor(name, config) {
        this.name = name;
        this.config = config;
        this.client = null;
        this.transport = null;
        this.tools = [];
        this.connected = false;
        this.reconnecting = false;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this._ready = null;
        this._resolveReady = null;
        this._resetReadyPromise();
    }

    _resetReadyPromise() {
        this._ready = new Promise((resolve) => {
            this._resolveReady = resolve;
        });
    }

    async start() {
        if (this.connected) return;

        const {Client, StdioClientTransport} = await getMcpSdk();

        this.transport = new StdioClientTransport({
            command: this.config.command,
            args: this.config.args || [],
            env: this.config.env || {...process.env}
        });

        this.client = new Client({name: 'wpbot', version: '1.0.0'}, {capabilities: {tools: {}}});

        try {
            await this.client.connect(this.transport);

            // The SDK handles tool listing and initialization
            const result = await this.client.listTools();
            this.tools = result.tools || [];
            this.connected = true;
            this.reconnectAttempts = 0;

            logger.info(`[MCP:${this.name}] Connected via stdio with ${this.tools.length} tool(s)`);

            if (this._resolveReady) this._resolveReady();

            // Set up error handling for reconnection
            this.transport.onclose = () => {
                logger.warn(`[MCP:${this.name}] Transport closed`);
                this._handleFailure();
            };
            this.client.onerror = (err) => {
                logger.error(`[MCP:${this.name}] Client error: ${err.message}`);
            };

            return this.tools;
        } catch (err) {
            logger.error(`[MCP:${this.name}] Connection failed: ${err.message}`);
            this._handleFailure();
            throw err;
        }
    }

    async _handleFailure() {
        if (this.connected) {
            this.connected = false;
            this._resetReadyPromise();
        }

        if (!this.reconnecting && this.reconnectAttempts < this.maxReconnectAttempts) {
            this.reconnecting = true;
            this.reconnectAttempts++;
            const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
            logger.info(
                `[MCP:${this.name}] Attempting reconnect ${this.reconnectAttempts}/${this.maxReconnectAttempts} in ${delay}ms...`
            );

            setTimeout(async () => {
                try {
                    await this.start();
                    this.reconnecting = false;
                } catch (err) {
                    this.reconnecting = false;
                    await this._handleFailure();
                }
            }, delay);
        }
    }

    async callTool(name, args) {
        return withRetry(
            async () => {
                if (!this.connected) {
                    await this._ready;
                }
                return await this.client.callTool({
                    name,
                    arguments: args || {}
                });
            },
            {
                maxRetries: 2,
                baseDelay: 1000,
                shouldRetry: (err) =>
                    !this.connected || err.message.includes('closed') || err.message.includes('not connected')
            }
        );
    }

    async stop() {
        this.reconnectAttempts = this.maxReconnectAttempts; // Disable auto-reconnect
        if (this.transport) {
            try {
                await this.transport.close();
            } catch {
            }
        }
        this.connected = false;
    }

    isRunning() {
        return this.connected;
    }
}

class McpSseProcess {
    constructor(name, config) {
        this.name = name;
        this.config = config; // { url, headers }
        this.client = null;
        this.transport = null;
        this.tools = [];
        this.connected = false;
        this._ready = null;
        this._resolveReady = null;
        this._resetReadyPromise();
    }

    _resetReadyPromise() {
        this._ready = new Promise((resolve) => {
            this._resolveReady = resolve;
        });
    }

    async start() {
        const {Client, SSEClientTransport} = await getMcpSdk();

        this.transport = new SSEClientTransport(new URL(this.config.url), {
            requestInit: {
                headers: this.config.headers || {}
            }
        });

        this.client = new Client({name: 'wpbot', version: '1.0.0'}, {capabilities: {tools: {}}});

        try {
            await this.client.connect(this.transport);
            const result = await this.client.listTools();
            this.tools = result.tools || [];
            this.connected = true;

            logger.info(`[MCP:${this.name}] Connected via SSE with ${this.tools.length} tool(s)`);

            if (this._resolveReady) this._resolveReady();

            this.transport.onclose = () => {
                logger.warn(`[MCP:${this.name}] SSE Transport closed`);
                this.connected = false;
                this._resetReadyPromise();
            };

            return this.tools;
        } catch (err) {
            logger.error(`[MCP:${this.name}] SSE connection failed: ${err.message}`);
            this.connected = false;
            throw err;
        }
    }

    async callTool(name, args) {
        if (!this.connected) {
            await this._ready;
        }
        return await this.client.callTool({
            name,
            arguments: args || {}
        });
    }

    async stop() {
        if (this.transport) {
            try {
                await this.transport.close();
            } catch {
            }
        }
        this.connected = false;
    }

    isRunning() {
        return this.connected;
    }
}

class McpServerManager {
    constructor() {
        this.servers = new Map();
        this.experts = new Map(); // Domain experts: expertName -> [serverNames]
    }

    async addServer(name, config) {
        if (this.servers.has(name)) {
            throw new Error(`MCP server "${name}" already exists`);
        }

        let server;
        if (config.url) {
            server = new McpSseProcess(name, config);
        } else {
            server = new McpServerProcess(name, config);
        }

        await server.start();
        this.servers.set(name, server);

        // Auto-assign to experts if expert tags exist in config
        if (config.experts) {
            for (const expert of config.experts) {
                this.addServerToExpert(expert, name);
            }
        }

        return server;
    }

    addServerToExpert(expertName, serverName) {
        if (!this.experts.has(expertName)) {
            this.experts.set(expertName, new Set());
        }
        this.experts.get(expertName).add(serverName);
    }

    getExpertTools(expertName) {
        const expertServers = this.experts.get(expertName);
        if (!expertServers) return [];

        const tools = [];
        for (const serverName of expertServers) {
            const server = this.servers.get(serverName);
            if (!server || !server.isRunning()) continue;
            for (const tool of server.tools) {
                tools.push(this._formatTool(serverName, tool));
            }
        }
        return tools;
    }

    _formatTool(serverName, tool) {
        return {
            type: 'function',
            function: {
                name: `${serverName}_${tool.name}`,
                description: tool.description || '',
                parameters: {
                    type: 'object',
                    properties: tool.inputSchema?.properties || {},
                    required: tool.inputSchema?.required || []
                }
            }
        };
    }

    async removeServer(name) {
        const server = this.servers.get(name);
        if (server) {
            server.stop();
            this.servers.delete(name);
            // Remove from experts
            for (const expertServers of this.experts.values()) {
                expertServers.delete(name);
            }
        }
    }

    async stopAll() {
        for (const [name, server] of this.servers) {
            server.stop();
        }
        this.servers.clear();
        this.experts.clear();
    }

    getMcpTools() {
        const tools = [];
        for (const [serverName, server] of this.servers) {
            if (!server.isRunning()) continue;
            for (const tool of server.tools) {
                tools.push(this._formatTool(serverName, tool));
            }
        }
        return tools;
    }

    findServerForTool(fullToolName) {
        for (const [serverName, server] of this.servers) {
            if (!server.isRunning()) continue;
            const prefix = serverName + '_';
            if (fullToolName.startsWith(prefix)) {
                const toolName = fullToolName.slice(prefix.length);
                if (server.tools.some((t) => t.name === toolName)) {
                    return {server, serverName, toolName};
                }
            }
        }
        return null;
    }

    async callTool(fullToolName, args) {
        const found = this.findServerForTool(fullToolName);
        if (!found) {
            throw new Error(`MCP tool "${fullToolName}" not found`);
        }
        return found.server.callTool(found.toolName, args);
    }

    formatToolResult(result) {
        if (!result || !result.content) return 'No result from MCP tool';
        return result.content
            .map((c) => {
                if (c.type === 'text') return c.text;
                if (c.type === 'resource') return `[Resource: ${c.resource?.uri || 'unknown'}]`;
                return `[${c.type} content]`;
            })
            .join('\n');
    }

    getServers() {
        const info = {};
        for (const [name, server] of this.servers) {
            info[name] = {
                connected: server.isRunning(),
                toolCount: server.tools.length,
                tools: server.tools.map((t) => t.name),
                config: server.config,
                type: server instanceof McpSseProcess ? 'sse' : 'stdio'
            };
        }
        return info;
    }

    getServerNames() {
        return [...this.servers.keys()];
    }

    hasServer(name) {
        return this.servers.has(name) && this.servers.get(name).isRunning();
    }
}

const mcpManager = new McpServerManager();

module.exports = {
    McpServerManager,
    McpServerProcess,
    mcpManager
};
