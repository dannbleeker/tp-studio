import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { viewCommands } from '@/components/command-palette/commands/view';
import { resetStoreForTest, useDocumentStore } from '@/store';
import { findCommand, runCommand } from './helpers';

beforeEach(resetStoreForTest);
afterEach(resetStoreForTest);

const s = () => useDocumentStore.getState();

describe('viewCommands — open-settings', () => {
  it('opens the settings dialog', async () => {
    await runCommand(findCommand(viewCommands, 'open-settings'));
    expect(s().settingsOpen).toBe(true);
  });
});
