"use strict";

const NETCATTY_MCP_SERVER_INSTRUCTIONS =
  "Use Netcatty tools for terminals, hosts, SFTP, vault, and port forwards. Call get_environment first; select by label or hostname and pass sessionId to terminal_execute/terminal_start. Reuse that session — never open duplicate connections/tabs or run ssh for an already-connected host. Never use the local shell for Netcatty session commands. Use vault_hosts_list and host_open only if none exists. 15 core tools load first; load_netcatty_tools adds more (all for all).";

module.exports = { NETCATTY_MCP_SERVER_INSTRUCTIONS };
