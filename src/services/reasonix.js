const { ReasonixManager } = require('../reasonix-manager');

let _manager = null;
let _onSessionComplete = null;

function getManager() {
  if (!_manager) {
    _manager = new ReasonixManager();
  }
  return _manager;
}

function setOnSessionComplete(callback) {
  _onSessionComplete = callback;
}

async function callReasonix(projectName, task, options = {}) {
  const mgr = getManager();
  const onComplete = options.onComplete
    ? options.onComplete
    : _onSessionComplete
      ? (session) => _onSessionComplete(session)
      : undefined;
  return mgr.createSession(projectName, task, { ...options, onComplete });
}

async function getReasonixDiff(sessionId) {
  const mgr = getManager();
  return mgr.getDiff(sessionId);
}

async function approveReasonix(sessionId, message) {
  const mgr = getManager();
  return mgr.approveSession(sessionId, message);
}

async function discardReasonix(sessionId) {
  const mgr = getManager();
  return mgr.discardSession(sessionId);
}

async function getReasonixSession(sessionId) {
  const mgr = getManager();
  return mgr.getSession(sessionId);
}

async function getReasonixSessions(gid) {
  const mgr = getManager();
  return mgr.listSessions(gid);
}

async function discoverProjects(dir) {
  const mgr = getManager();
  return mgr.discover(dir);
}

async function listProjects() {
  const mgr = getManager();
  return mgr.listProjects();
}

async function getProject(name) {
  const mgr = getManager();
  return mgr.getProject(name);
}

async function addProject(name, projectPath) {
  const mgr = getManager();
  return mgr.addProject(name, projectPath);
}

async function removeProject(name) {
  const mgr = getManager();
  return mgr.removeProject(name);
}

async function excludeProject(name) {
  const mgr = getManager();
  return mgr.excludeProject(name);
}

module.exports = {
  setOnSessionComplete,
  callReasonix,
  getReasonixDiff,
  approveReasonix,
  discardReasonix,
  getReasonixSession,
  getReasonixSessions,
  discoverProjects,
  listProjects,
  getProject,
  addProject,
  removeProject,
  excludeProject
};
