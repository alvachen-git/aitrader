import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import { addressSchema, executionEnvelopeSchema, safeUnsigned } from './contracts';

export const SESSION_DURATION_MS = 30 * 60_000;
export const SESSION_NAME = EXECUTION_PROFILE.sessionName;
export const approvalActionSchema = z
  .strictObject({
    type: z.literal('approveAgent'),
    signatureChainId: z
      .string()
      .regex(/^0x[0-9a-f]+$/)
      .refine((v) => Number.isSafeInteger(Number(BigInt(v))) && BigInt(v) > 0n),
    hyperliquidChain: z.literal(EXECUTION_PROFILE.chain),
    agentAddress: addressSchema.transform((v) => v.toLowerCase()),
    agentName: z
      .string()
      .regex(new RegExp(`^${EXECUTION_PROFILE.sessionName} valid_until \\d{13}$`)),
    nonce: safeUnsigned.positive(),
  })
  .superRefine((v, ctx) => {
    const expiry = Number(v.agentName.split(' ').at(-1));
    if (expiry <= v.nonce || expiry - v.nonce > SESSION_DURATION_MS)
      ctx.addIssue({ code: 'custom', message: 'INVALID_SESSION_WINDOW' });
  });
export const approvalEnvelopeSchema = z
  .strictObject({
    action: approvalActionSchema,
    nonce: safeUnsigned.positive(),
    signature: executionEnvelopeSchema.shape.signature,
  })
  .refine((v) => v.nonce === v.action.nonce);
export type ApprovalAction = z.infer<typeof approvalActionSchema>;
