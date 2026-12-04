import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import {
  addressSchema,
  safeUnsigned,
  approvalActionSchema,
  type ApprovalAction,
} from '@stockperp/execution-domain';

export const DOMAIN_FIELDS = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
] as const;
export const AGENT_FIELDS = [
  { name: 'source', type: 'string' },
  { name: 'connectionId', type: 'bytes32' },
] as const;
export const CHECK_FIELDS = [
  { name: 'purpose', type: 'string' },
  { name: 'network', type: 'string' },
  { name: 'origin', type: 'string' },
  { name: 'account', type: 'address' },
  { name: 'challenge', type: 'bytes32' },
  { name: 'expiresAt', type: 'uint256' },
] as const;
export const CHECK_PURPOSE = 'Wallet compatibility check only. No order or asset authorization.';
export const SIGNING_DOMAIN = Object.freeze({
  name: 'Exchange',
  version: '1',
  chainId: 1337,
  verifyingContract: '0x0000000000000000000000000000000000000000',
} as const);
const hash = z.string().regex(/^0x[0-9a-f]{64}$/);
const fields = <const T extends readonly { name: string; type: string }[]>(expected: T) =>
  z
    .array(z.strictObject({ name: z.string(), type: z.string() }))
    .refine((value) => JSON.stringify(value) === JSON.stringify(expected))
    .transform(() => expected);
const domain = <T extends 'Exchange' | 'StockPerp Wallet Check'>(name: T) =>
  z.strictObject({
    name: z.literal(name),
    version: z.literal('1'),
    chainId: z.literal(1337),
    verifyingContract: z.literal(SIGNING_DOMAIN.verifyingContract),
  });
export const l1TypedDataSchema = z.strictObject({
  domain: domain('Exchange'),
  types: z.strictObject({ EIP712Domain: fields(DOMAIN_FIELDS), Agent: fields(AGENT_FIELDS) }),
  primaryType: z.literal('Agent'),
  message: z.strictObject({ source: z.literal(EXECUTION_PROFILE.source), connectionId: hash }),
});
export const checkTypedDataSchema = z.strictObject({
  // This is a generic, non-executable message, not a Hyperliquid L1 signing probe.
  domain: domain('StockPerp Wallet Check').extend({ chainId: safeUnsigned.positive() }),
  types: z.strictObject({ EIP712Domain: fields(DOMAIN_FIELDS), WalletCheck: fields(CHECK_FIELDS) }),
  primaryType: z.literal('WalletCheck'),
  message: z.strictObject({
    purpose: z.literal(CHECK_PURPOSE),
    network: z.literal(EXECUTION_PROFILE.network),
    origin: z
      .string()
      .url()
      .max(256)
      .refine((value) => {
        const url = new URL(value);
        return url.origin === value && ['http:', 'https:'].includes(url.protocol);
      }),
    account: addressSchema.transform((value) => value.toLowerCase()),
    challenge: hash,
    expiresAt: safeUnsigned,
  }),
});
export const APPROVAL_FIELDS = [
  { name: 'hyperliquidChain', type: 'string' },
  { name: 'agentAddress', type: 'address' },
  { name: 'agentName', type: 'string' },
  { name: 'nonce', type: 'uint64' },
] as const;
export const approvalTypedDataSchema = z
  .strictObject({
    domain: z.strictObject({
      name: z.literal('HyperliquidSignTransaction'),
      version: z.literal('1'),
      chainId: safeUnsigned.positive(),
      verifyingContract: z.literal(SIGNING_DOMAIN.verifyingContract),
    }),
    types: z.strictObject({
      EIP712Domain: fields(DOMAIN_FIELDS),
      'HyperliquidTransaction:ApproveAgent': fields(APPROVAL_FIELDS),
    }),
    primaryType: z.literal('HyperliquidTransaction:ApproveAgent'),
    message: z.strictObject({
      hyperliquidChain: z.literal(EXECUTION_PROFILE.chain),
      agentAddress: addressSchema,
      agentName: z.string(),
      nonce: safeUnsigned.positive(),
    }),
  })
  .superRefine((v, ctx) => {
    if (
      !approvalActionSchema.safeParse({
        type: 'approveAgent',
        signatureChainId: '0x' + v.domain.chainId.toString(16),
        ...v.message,
      }).success
    )
      ctx.addIssue({ code: 'custom', message: 'INVALID_SESSION_APPROVAL' });
  });
export function buildApprovalTypedData(input: ApprovalAction) {
  const action = approvalActionSchema.parse(input);
  return approvalTypedDataSchema.parse({
    domain: {
      ...SIGNING_DOMAIN,
      name: 'HyperliquidSignTransaction',
      chainId: Number(BigInt(action.signatureChainId)),
    },
    types: { EIP712Domain: DOMAIN_FIELDS, 'HyperliquidTransaction:ApproveAgent': APPROVAL_FIELDS },
    primaryType: 'HyperliquidTransaction:ApproveAgent',
    message: {
      hyperliquidChain: EXECUTION_PROFILE.chain,
      agentAddress: action.agentAddress,
      agentName: action.agentName,
      nonce: action.nonce,
    },
  });
}
export const walletTypedDataSchema = z.union([
  l1TypedDataSchema,
  checkTypedDataSchema,
  approvalTypedDataSchema,
]);
export type WalletTypedData = z.infer<typeof walletTypedDataSchema>;
