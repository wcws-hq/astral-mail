import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { codeProblem, needsVerification, normalizeAddress, proofFits, unverifiedByServer } from '../../web/js/views/settings/model/identity-verify.js';

const ALLOWED = ['demo@example.test', 'Alias@example.test'];
const facts = (overrides = {}) => ({ enabled: true, customFrom: true, email: 'sales@example.test', original: '', allowedEmails: ALLOWED, ...overrides });

describe('when a new From address has to be proved', () => {
  it('asks for a new address the mailbox does not own', () => {
    assert.equal(needsVerification(facts()), true);
    assert.equal(needsVerification(facts({ email: ' SALES@Example.Test ' })), true, 'letter case and blanks do not matter');
  });

  it('does not ask for an address the mailbox owns, in any letter case', () => {
    for (const own of ['demo@example.test', 'DEMO@example.test', 'alias@example.test', ' alias@EXAMPLE.test ']) assert.equal(needsVerification(facts({ email: own })), false, own);
  });

  it('does not ask while the person is only editing an identity whose address does not change', () => {
    assert.equal(needsVerification(facts({ original: 'sales@example.test' })), false);
    assert.equal(needsVerification(facts({ original: 'SALES@example.test ' })), false);
    assert.equal(needsVerification(facts({ original: 'sales@example.test', email: 'other@example.test' })), true, 'but a different address is new');
  });

  it('does not ask for something that is not an address yet', () => {
    for (const email of ['', 'sales', 'sales@', 'sales@example', '@example.test']) assert.equal(needsVerification(facts({ email })), false, email);
  });

  it('does not ask when the address cannot be typed (only the mailbox\'s own addresses are offered) or the server cannot check', () => {
    assert.equal(needsVerification(facts({ customFrom: false })), false);
    assert.equal(needsVerification(facts({ enabled: false })), false);
  });

  it('says out loud when it would have asked but the server cannot', () => {
    assert.equal(unverifiedByServer(facts({ enabled: false })), true);
    assert.equal(unverifiedByServer(facts({ enabled: true })), false);
    assert.equal(unverifiedByServer(facts({ enabled: false, email: 'demo@example.test' })), false);
    assert.equal(unverifiedByServer(facts({ enabled: false, customFrom: false })), false);
  });
});

describe('what a proof is good for in the dialog', () => {
  const proof = { email: 'sales@example.test', token: 'x.y', expiresAt: 2_000 };

  it('fits the address it was made for until it runs out', () => {
    assert.equal(proofFits(proof, 'sales@example.test', 1_999), true);
    assert.equal(proofFits(proof, ' Sales@Example.test ', 1_000), true);
    assert.equal(proofFits(proof, 'sales@example.test', 2_000), false);
  });

  it('does not fit another address, and nothing fits without a proof', () => {
    assert.equal(proofFits(proof, 'other@example.test', 1_000), false);
    assert.equal(proofFits(proof, '', 1_000), false);
    assert.equal(proofFits(null, 'sales@example.test', 1_000), false);
    assert.equal(proofFits(undefined, 'sales@example.test', 1_000), false);
  });
});

describe('codes', () => {
  it('are six digits', () => {
    assert.equal(codeProblem('482910'), '');
    assert.equal(codeProblem(' 482910 '), '');
    for (const bad of ['', '48291', '4829101', 'abcdef', '48 2910', '４８２９１０']) assert.equal(codeProblem(bad), 'Enter the 6-digit code from the email.', bad);
  });

  it('normalises addresses the way the server does', () => {
    assert.equal(normalizeAddress('  Sales@Example.TEST '), 'sales@example.test');
    assert.equal(normalizeAddress(undefined), '');
  });
});
