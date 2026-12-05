const {listAgentFactDirections} = require('./history');

function listFacts(scope = 'global', options = {}) {
    return listAgentFactDirections(scope, {
        ...options,
        allScopes: scope === 'all' || options.allScopes,
        kind: 'fact'
    });
}

function listDirections(scope = 'global', options = {}) {
    return listAgentFactDirections(scope, {
        ...options,
        allScopes: scope === 'all' || options.allScopes,
        kind: 'direction'
    });
}

module.exports = {
    listFacts,
    listDirections
};
