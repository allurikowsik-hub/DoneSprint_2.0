import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Static invariant verification for firestore.rules.
 * Run with: npx tsx firestore.rules.test.ts
 */
const rulesPath = path.resolve(
  process.cwd(),
  fs.existsSync(path.resolve(process.cwd(), 'firestore.rules'))
    ? 'firestore.rules'
    : 'DRAFT_firestore.rules'
);
const rules = fs.readFileSync(rulesPath, 'utf-8');

assert.ok(rules.includes("rules_version = '2';"), 'Rules version must be 2');
assert.ok(rules.includes('allow read, write: if false;'), 'Default deny catch-all required');
assert.ok(rules.includes('request.auth.token.email_verified == true'), 'Email verification required');
assert.ok(rules.includes('allow list: if false;'), 'User profile enumeration must be denied');
assert.ok(rules.includes('hasOnly('), 'Strict schema key whitelisting required');
assert.ok(rules.includes('affectedKeys().hasOnly('), 'Update field whitelisting required');
assert.ok(rules.includes('request.time'), 'Server timestamp enforcement required');
assert.ok(rules.includes('incoming().email == request.auth.token.email'), 'Profile email must match verified token');
assert.ok(rules.includes('incoming().uid == existing().uid'), 'Profile uid must be immutable');
assert.ok(rules.includes('incoming().createdAt == existing().createdAt'), 'createdAt must be immutable');
assert.ok(rules.includes('incoming().userId == existing().userId'), 'dailyUsage userId must be immutable');
assert.ok(rules.includes('incoming().dateKey == existing().dateKey'), 'dailyUsage dateKey must be immutable');
assert.ok(rules.includes('allow delete: if false;'), 'Deletes must be denied');

console.log(`PASS: All Firestore security rule invariants verified in ${path.basename(rulesPath)}`);
