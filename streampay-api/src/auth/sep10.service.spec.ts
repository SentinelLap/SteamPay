import { Account, BASE_FEE, Keypair, Operation, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { Sep10Service } from './sep10.service';

const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
const NONCE = 'f'.repeat(64);

function buildChallenge(source: string, nonce: string, now: number, ttl: number): Transaction {
  const account = new Account(source, '0');
  return new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.manageData({ name: Sep10Service.MANAGE_DATA_NAME, value: nonce }))
    .addOperation(
      Operation.manageData({ name: Sep10Service.WEB_AUTH_DOMAIN, value: 'localhost' }),
    )
    .setTimebounds(now, now + ttl)
    .build();
}

describe('Sep10Service.extractNonce', () => {
  it('reads the nonce from a well-formed challenge', () => {
    const keypair = Keypair.random();
    const tx = buildChallenge(keypair.publicKey(), NONCE, 1000, 300);
    expect(Sep10Service.extractNonce(tx)).toBe(NONCE);
  });

  it('rejects a transaction that does not have exactly two operations', () => {
    const keypair = Keypair.random();
    const tx = new TransactionBuilder(new Account(keypair.publicKey(), '0'), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(Operation.manageData({ name: Sep10Service.MANAGE_DATA_NAME, value: NONCE }))
      .setTimebounds(1000, 1300)
      .build();

    expect(Sep10Service.extractNonce(tx)).toBeNull();
  });

  it('rejects a transaction whose first operation is not the nonce manage-data', () => {
    const keypair = Keypair.random();
    const tx = new TransactionBuilder(new Account(keypair.publicKey(), '0'), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(Operation.manageData({ name: Sep10Service.WEB_AUTH_DOMAIN, value: 'localhost' }))
      .addOperation(Operation.manageData({ name: Sep10Service.MANAGE_DATA_NAME, value: NONCE }))
      .setTimebounds(1000, 1300)
      .build();

    expect(Sep10Service.extractNonce(tx)).toBeNull();
  });
});

describe('Sep10Service.isWithinTimeBounds', () => {
  it('accepts a timestamp inside the window', () => {
    const keypair = Keypair.random();
    const tx = buildChallenge(keypair.publicKey(), NONCE, 1000, 300);
    expect(Sep10Service.isWithinTimeBounds(tx, 1100)).toBe(true);
  });

  it('rejects a timestamp outside the window', () => {
    const keypair = Keypair.random();
    const tx = buildChallenge(keypair.publicKey(), NONCE, 1000, 300);
    expect(Sep10Service.isWithinTimeBounds(tx, 1400)).toBe(false);
  });
});

describe('Sep10Service.verifySignature', () => {
  it('accepts a signature made by the challenge source key', () => {
    const keypair = Keypair.random();
    const tx = buildChallenge(keypair.publicKey(), NONCE, 1000, 300);
    tx.sign(keypair);

    expect(Sep10Service.verifySignature(tx, keypair.publicKey())).toBe(true);
  });

  it('rejects a signature that does not match the challenge source', () => {
    const source = Keypair.random();
    const attacker = Keypair.random();
    const tx = buildChallenge(source.publicKey(), NONCE, 1000, 300);
    tx.sign(attacker);

    expect(Sep10Service.verifySignature(tx, source.publicKey())).toBe(false);
  });

  it('rejects when checked against a different address', () => {
    const signer = Keypair.random();
    const other = Keypair.random();
    const tx = buildChallenge(signer.publicKey(), NONCE, 1000, 300);
    tx.sign(signer);

    expect(Sep10Service.verifySignature(tx, other.publicKey())).toBe(false);
  });
});
