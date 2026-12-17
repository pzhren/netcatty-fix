import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { FolderConnectorMenu } from './AiWorkbenchPage';
import type { Host } from '../../domain/models/connection';

const t = ((key: string) => key) as never;

const hosts = [
  { id: 'h1', label: 'PCL-h20', hostname: '10.42.206.98', username: 'u', group: 'PCL', tags: [], os: 'linux' },
  { id: 'h2', label: 'A17-zutao', hostname: '10.20.10.28', username: 'u', group: 'PCL', tags: [], os: 'linux' },
  { id: 'h3', label: 'SYSU-10924', hostname: '1.1.1.1', username: 'u', group: 'SYSU/GPU', tags: [], os: 'linux' },
  { id: 'h4', label: 'loose-1', hostname: '2.2.2.2', username: 'u', group: '', tags: [], os: 'linux' },
] as unknown as Host[];

const render = () => renderToStaticMarkup(
  <FolderConnectorMenu
    t={t}
    hosts={hosts}
    connection={null as never}
    connectedLabel=""
    isConnected={false}
    open
    onOpenChange={() => {}}
    onConnectServer={() => {}}
    onConnectLocal={() => {}}
    onDisconnect={() => {}}
    onShowFiles={() => {}}
  />,
);

describe('FolderConnectorMenu 结构（2026-12-10 用户要求）', () => {
  it('两个连接入口并排同层，且在分组列表之前', () => {
    const html = render();
    const actionsIdx = html.indexOf('data-ai-workbench-connect-actions');
    const serverIdx = html.indexOf('data-ai-workbench-connect-server-tab');
    const localIdx = html.indexOf('data-ai-workbench-pick-local');
    const groupIdx = html.indexOf('data-ai-workbench-folder-group=');
    expect(actionsIdx).toBeGreaterThan(-1);
    expect(serverIdx).toBeGreaterThan(actionsIdx);
    expect(localIdx).toBeGreaterThan(serverIdx);
    expect(groupIdx).toBeGreaterThan(localIdx);
    // 容器是两列网格 => 同一层级并排
    expect(html.slice(Math.max(0, actionsIdx - 220), actionsIdx + 60)).toMatch(/grid-cols-2/);
  });

  it('按分组渲染分组头，带折叠标志', () => {
    const html = render();
    expect(html).toMatch(/data-ai-workbench-folder-group="PCL"/);
    expect(html).toMatch(/data-ai-workbench-folder-group-header="PCL"/);
    expect(html).toMatch(/data-ai-workbench-folder-group-header="SYSU\/GPU"/);
    expect(html).toMatch(/data-collapsed="false"/);
  });

  it('散主机（无分组）不渲染分组头', () => {
    const html = render();
    expect(html).toMatch(/data-ai-workbench-folder-group="__none__"/);
    expect(html).not.toMatch(/data-ai-workbench-folder-group-header="__none__"/);
  });

  it('主机按分组归位渲染', () => {
    const html = render();
    for (const id of ['h1', 'h2', 'h3', 'h4']) {
      expect(html).toMatch(new RegExp(`data-ai-workbench-folder-host="${id}"`));
    }
  });

  it('折叠状态持久化到独立 key，不与历史树混淆', () => {
    const src = readFileSync(new URL('./AiWorkbenchPage.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/FOLDER_MENU_GROUP_COLLAPSE_KEY\s*=\s*'netcatty\.aiWorkbench\.folderMenuGroupCollapsed'/);
    expect(src).toMatch(/writeFolderMenuGroupCollapsed\(next\)/);
  });
});

// 远程工作文件夹关联（2026-12-10 用户要求）：连接服务器后可选择工作目录
const renderServer = (workDir?: string) => renderToStaticMarkup(
  <FolderConnectorMenu
    t={t}
    hosts={hosts}
    connection={{ kind: 'server', hostId: 'h3', sessionId: 's1', workDir } as never}
    connectedLabel="SYSU-10924"
    isConnected
    open
    onOpenChange={() => {}}
    onConnectServer={() => {}}
    onConnectLocal={() => {}}
    onDisconnect={() => {}}
    onShowFiles={() => {}}
    onSelectWorkDir={() => {}}
  />,
);

describe('FolderConnectorMenu 远程工作目录选择（2026-12-10）', () => {
  it('server 连接时显示工作目录行与「选择」入口', () => {
    const html = renderServer();
    expect(html).toMatch(/data-ai-workbench-workdir-row="true"/);
    expect(html).toMatch(/data-ai-workbench-pick-workdir="true"/);
  });

  it('未设置 workDir 时显示默认 ~', () => {
    const html = renderServer();
    expect(html).toMatch(/~/);
  });

  it('已设置 workDir 时显示该远程路径', () => {
    const html = renderServer('WORKDIR_MARKER_XYZ');
    expect(html).toContain('WORKDIR_MARKER_XYZ');
  });

  it('选择器的确认按钮挂载（供选中后设为工作文件夹）', () => {
    const src = readFileSync(new URL('./AiWorkbenchPage.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/data-ai-workbench-workdir-confirm/);
    expect(src).toMatch(/onSelectWorkDir\?\.\(pickerPath\)/);
  });
});

describe('FolderConnectorMenu 连接时直接选工作目录（2026-12-10 用户要求）', () => {
  const src = () => readFileSync(new URL('./AiWorkbenchPage.tsx', import.meta.url), 'utf8');

  it('点主机时标记待办主机并连接（onSelectWorkDir 存在时保持菜单打开）', () => {
    const code = src();
    expect(code).toMatch(/setPendingHostId\(host\.id\)/);
    expect(code).toMatch(/if \(onSelectWorkDir\) \{[\s\S]*?setPendingHostId\(host\.id\)[\s\S]*?onConnectServer\(host\)/);
  });

  it('连接就绪后自动打开目录选择器（effect 命中目标主机 sessionId）', () => {
    const code = src();
    expect(code).toMatch(
      /connection\?\.kind === 'server' && connection\.hostId === pendingHostId && connection\.sessionId[\s\S]*?setPickerPath\(connection\.workDir \|\| '~'\)/,
    );
  });

  it('列目录失败自动重试（SSH 刚建连时 SFTP 未必就绪）', () => {
    const code = src();
    expect(code).toMatch(/pickerAttempt < 6/);
    expect(code).toMatch(/setPickerAttempt\(\(n\) => n \+ 1\), 700\)/);
  });

  it('连接等待中有提示行与取消入口', () => {
    const code = src();
    expect(code).toMatch(/data-ai-workbench-connect-picking="true"/);
    expect(code).toMatch(/data-ai-workbench-connect-pick-cancel="true"/);
    expect(code).toMatch(/aiWorkbench\.connectPickWorkDirHint/);
  });

  it('五语言 i18n 均含新增 key', () => {
    const keys = ['aiWorkbench.selectWorkDirTitle', 'aiWorkbench.connectPickWorkDirHint', 'aiWorkbench.cancel'];
    for (const loc of ['zh-CN', 'zh-TW', 'en', 'ru', 'es']) {
      const content = readFileSync(new URL(`../../application/i18n/locales/${loc}/ai.ts`, import.meta.url), 'utf8');
      for (const key of keys) expect(content).toContain(`'${key}'`);
    }
  });
});
