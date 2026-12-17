/**
 * Workbench skill marketplace catalog (v1, bundled).
 *
 * Each entry is installed by writing a `<slug>/SKILL.md` into the user skills
 * directory via the `netcatty:ai:user-skills:install` bridge — the same
 * directory the manual "Skills" folder uses, so installed entries become
 * first-class user skills (auto-matched by prompt or explicitly invoked with
 * the composer's skill picker).
 *
 * An entry counts as installed when its slug already exists in the live
 * skills status — users can also add the same skill manually and the
 * marketplace will show it as installed instead of duplicating it.
 */

export type WorkbenchMarketCategoryId = 'all' | 'ops' | 'security' | 'config' | 'learn' | 'release' | 'auto';

export interface WorkbenchMarketSkill {
  slug: string;
  emoji: string;
  name: string;
  description: string;
  content: string;
  category?: Exclude<WorkbenchMarketCategoryId, 'all'>;
}

export const WORKBENCH_MARKET_CATEGORIES: Array<{
  id: WorkbenchMarketCategoryId;
  emoji: string;
  labelKey: string;
}> = [
  { id: 'all', emoji: '🗂️', labelKey: 'aiWorkbench.marketCatAll' },
  { id: 'ops', emoji: '🛠️', labelKey: 'aiWorkbench.marketCatOps' },
  { id: 'security', emoji: '🔒', labelKey: 'aiWorkbench.marketCatSecurity' },
  { id: 'config', emoji: '📄', labelKey: 'aiWorkbench.marketCatConfig' },
  { id: 'learn', emoji: '🎓', labelKey: 'aiWorkbench.marketCatLearn' },
  { id: 'release', emoji: '📦', labelKey: 'aiWorkbench.marketCatRelease' },
  { id: 'auto', emoji: '⏱️', labelKey: 'aiWorkbench.marketCatAuto' },
];

// Keyword rules for skills without an explicit catalog category (GitHub
// results, manually added user skills, externally installed agent skills).
// Checked in order; first hit wins; ops is the fallback bucket.
const MARKET_CATEGORY_KEYWORDS: Array<{
  id: Exclude<WorkbenchMarketCategoryId, 'all'>;
  words: string[];
}> = [
  { id: 'security', words: ['security', 'audit', 'firewall', 'permission', 'vulnerab', '安全', '审计', '权限', '加固'] },
  { id: 'config', words: ['yaml', 'json', 'toml', 'config', 'lint', 'validat', 'schema', 'manifest', '配置', '校验'] },
  { id: 'learn', words: ['explain', 'teach', 'teacher', 'tutorial', 'quiz', '学习', '解释', '教学', '讲解'] },
  { id: 'release', words: ['release', 'changelog', 'commit', 'git', '发布', '版本'] },
  { id: 'auto', words: ['cron', 'schedule', 'automat', 'workflow', '定时', '自动化', '批处理'] },
];

export function classifyMarketSkill(
  name: string,
  description: string,
  fallback: Exclude<WorkbenchMarketCategoryId, 'all'> = 'ops',
): Exclude<WorkbenchMarketCategoryId, 'all'> {
  const text = `${name} ${description}`.toLowerCase();
  for (const rule of MARKET_CATEGORY_KEYWORDS) {
    if (rule.words.some((word) => text.includes(word))) return rule.id;
  }
  return fallback;
}

export const WORKBENCH_MARKET_SKILLS: WorkbenchMarketSkill[] = [  {
    slug: 'server-doctor',
    category: 'ops',
    emoji: '🩺',
    name: 'Server Doctor',
    description: 'Diagnose server health: CPU, memory, disk, load, key processes and recent errors, then summarize with fix suggestions.',
    content: `# Server Doctor

When the user asks to check a server's health or diagnose slowness:

1. Run a quick battery of read-only commands:
   - uptime, cat /proc/loadavg
   - free -h (or vm_stat on macOS)
   - df -h
   - top -b -n1 | head -30 (or ps aux sorted by CPU/mem)
   - dmesg | tail -50 or journalctl -p err -n 50 when available
2. Identify the top offender (CPU / memory / disk / network / specific process).
3. Produce a structured diagnosis:
   - 现状摘要 (one line per metric, with the actual numbers)
   - 根因判断 (most likely cause, ranked)
   - 建议操作 (concrete commands, clearly marked as requiring confirmation before anything destructive)
4. Never run restart/kill/rm commands without explicit user approval.`,
  },
  {
    slug: 'log-triage',
    category: 'ops',
    emoji: '🧾',
    name: 'Log Triage',
    description: 'Scan application or system logs for errors and anomalies, cluster repeated failures and propose next steps.',
    content: `# Log Triage

When the user asks to analyze logs:

1. Ask for (or detect) the log location; prefer tail/grep with line limits to avoid dumping huge files.
2. Extract ERROR/FATAL/WARN lines plus surrounding context.
3. Cluster repeated failures by signature (same exception, same endpoint, same code path) and count occurrences.
4. Output:
   - Top failure clusters (signature, count, first/last seen)
   - Time correlation (did failures start after a deploy/restart?)
   - Suggested next commands to narrow down the root cause.
5. Keep the terminal buffer in mind: prefer targeted commands (grep -A2 -B2) over full-file reads.`,
  },
  {
    slug: 'deploy-helper',
    category: 'ops',
    emoji: '🚀',
    name: 'Deploy Helper',
    description: 'Guided deployments: check service status, pull latest code, restart services safely, and verify health after the change.',
    content: `# Deploy Helper

When the user asks to deploy or restart a service:

1. Before touching anything, record current state: service status (systemctl status / pm2 list / docker ps), current git commit, disk space.
2. Present the deployment plan as numbered steps and wait for confirmation.
3. Execute step by step, checking output after each step; abort on the first unexpected failure.
4. After the change, verify: process is up, port is listening (ss -tlnp), recent log lines show no new errors.
5. If rollback is needed, restore the previously recorded state (old commit / previous container image).`,
  },
  {
    slug: 'shell-teacher',
    category: 'learn',
    emoji: '🎓',
    name: 'Shell Teacher',
    description: 'Explain any shell command or output line by line, with safer alternatives and common pitfalls.',
    content: `# Shell Teacher

When the user asks what a command does or how to achieve something in a shell:

1. Break the command into parts and explain each (flags included) in the user's language.
2. Show what the command outputs and how to read it.
3. Point out pitfalls (destructive flags, glob surprises, quoting issues) and offer a safer equivalent when relevant.
4. For "how do I ..." questions, give one recommended command plus at most two alternatives with trade-offs.`,
  },
  {
    slug: 'cron-builder',
    category: 'auto',
    emoji: '⏰',
    name: 'Cron Builder',
    description: 'Translate natural-language schedules into correct cron expressions, verify them and explain each field.',
    content: `# Cron Builder

When the user describes a schedule in natural language:

1. Convert it to a cron expression; validate field ranges (minutes 0-59, hours 0-23, day-of-month 1-31, month 1-12, day-of-week 0-7).
2. Always show the field-by-field breakdown and the next 3 run times (compute them, don't guess).
3. Prefer crontab -l to check existing entries before suggesting an install command.
4. Warn about timezone assumptions and suggest logging output (>> /var/log/... 2>&1) for verification.`,
  },
  {
    slug: 'security-audit',
    category: 'security',
    emoji: '🔒',
    name: 'Security Audit',
    description: 'Quick server security checklist: open ports, SSH config, failed logins, world-writable files and suspicious processes.',
    content: `# Security Audit

When the user asks for a security check:

1. Read-only survey:
   - ss -tlnp (listening ports and owning processes)
   - sshd effective config (PermitRootLogin, PasswordAuthentication)
   - last / lastb summaries (failed login spikes)
   - users with shells, sudo group members
   - find for world-writable files in sensitive paths (limited depth)
2. Report findings as: 风险等级 (高/中/低) + 证据 (actual command output) + 修复建议.
3. Strictly read-only: never modify configs, close ports, or delete files without explicit approval.`,
  },
  {
    slug: 'yaml-doctor',
    category: 'config',
    emoji: '📄',
    name: 'YAML Doctor',
    description: 'Validate and repair YAML/JSON config files (docker-compose, CI pipelines, k8s manifests) with common-issue checks.',
    content: `# YAML Doctor

When the user asks to check or fix a YAML/JSON config:

1. Read the file (small files fully; large ones by section).
2. Check for: indentation errors, duplicate keys, wrong types (ports as strings), missing required fields for the target format (docker-compose / GitHub Actions / k8s), deprecated keys.
3. Output the corrected file or a minimal diff, plus one-line explanations for each fix.
4. If validation tooling exists in the environment (docker compose config, kubectl --dry-run), offer to run it.`,
  },
  {
    slug: 'release-notes',
    category: 'release',
    emoji: '📝',
    name: 'Release Notes',
    description: 'Turn git commits and diffs between two revisions into clean, user-facing release notes grouped by change type.',
    content: `# Release Notes

When the user asks for release notes or a changelog:

1. Determine the revision range (default: last tag → HEAD).
2. Collect git log --oneline and diff --stat between the two revisions.
3. Group changes into: ✨ 新功能 / 🐛 修复 / ⚠️ 破坏性变更 / 🔧 其他.
4. Rewrite commits into user-facing language (not commit jargon); merge related commits into one bullet.
5. Flag anything that looks like a breaking change (removed flags, renamed endpoints, schema changes).`,
  },
];

// ---------------------------------------------------------------------------
// GitHub-installed repo tracking. The installed skill's slug comes from its
// SKILL.md frontmatter and can differ from the repo-name slug shown in the
// marketplace list, so remember repo -> slug in localStorage for dedupe.
// ---------------------------------------------------------------------------

const GITHUB_INSTALLED_REPOS_KEY = 'netcatty.aiWorkbench.githubInstalledRepos';

export function readGithubInstalledRepos(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(GITHUB_INSTALLED_REPOS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function rememberGithubInstalledRepo(repo: string, slug: string): void {
  try {
    const next = { ...readGithubInstalledRepos(), [repo]: slug };
    window.localStorage.setItem(GITHUB_INSTALLED_REPOS_KEY, JSON.stringify(next));
  } catch {
    // localStorage unavailable — installed state just won't persist.
  }
}
