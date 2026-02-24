import { frameworkManifest, type FrameworkManifest } from "../contracts";

export interface CompatibilityReport {
  compatible: boolean;
  reasons: string[];
}

export function checkKernelCompatibility(
  incoming: Pick<FrameworkManifest, "kernelContractVersion" | "zeroContractVersion" | "mcpContractVersion">,
  baseline: FrameworkManifest = frameworkManifest,
): CompatibilityReport {
  const reasons: string[] = [];

  if (incoming.kernelContractVersion !== baseline.kernelContractVersion) {
    reasons.push(
      `kernelContractVersion mismatch: expected ${baseline.kernelContractVersion}, got ${incoming.kernelContractVersion}`,
    );
  }

  if (incoming.zeroContractVersion !== baseline.zeroContractVersion) {
    reasons.push(
      `zeroContractVersion mismatch: expected ${baseline.zeroContractVersion}, got ${incoming.zeroContractVersion}`,
    );
  }

  if (incoming.mcpContractVersion !== baseline.mcpContractVersion) {
    reasons.push(
      `mcpContractVersion mismatch: expected ${baseline.mcpContractVersion}, got ${incoming.mcpContractVersion}`,
    );
  }

  return {
    compatible: reasons.length === 0,
    reasons,
  };
}
