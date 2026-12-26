import test from 'node:test';
import assert from 'node:assert/strict';

import { classifySetupAuthError } from '../src/authError';
import { GitHubOperationError } from '../src/userFacingError';

test('classifies missing gh binary as gh_not_installed', () => {
  const reason = classifySetupAuthError(new Error('spawn gh ENOENT'));
  assert.equal(reason, 'gh_not_installed');
});

test('classifies engine statuses without reading their message', () => {
  const reasonFor = (status: 'not_installed' | 'not_authenticated' | 'rate_limited') =>
    classifySetupAuthError(new GitHubOperationError(status, 'Reworded.'));
  assert.equal(reasonFor('not_installed'), 'gh_not_installed');
  assert.equal(reasonFor('not_authenticated'), 'gh_not_authenticated');
  assert.equal(reasonFor('rate_limited'), 'load_failed');
});

test('classifies GitHub API 401 as gh_not_authenticated', () => {
  const reason = classifySetupAuthError(
    new Error('GitHub API GET 401: {"message":"Bad credentials"}')
  );
  assert.equal(reason, 'gh_not_authenticated');
});

test('classifies GitHub API 403 as gh_not_authenticated', () => {
  const reason = classifySetupAuthError(
    new Error('GitHub API GET 403: {"message":"forbidden"}')
  );
  assert.equal(reason, 'gh_not_authenticated');
});

test('classifies non-auth failures as load_failed', () => {
  const reason = classifySetupAuthError(new Error('request timed out while loading pull requests'));
  assert.equal(reason, 'load_failed');
});
