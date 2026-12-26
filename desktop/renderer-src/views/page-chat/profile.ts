interface DomainProfile {
  tagline: string;
  starters: string[];
}

export function domainProfile(description?: string, scenarios?: readonly string[]): DomainProfile {
  const starters = Array.isArray(scenarios) ? [...new Set(scenarios.filter(item => typeof item === "string" && item.trim()))].slice(0, 3) : [];
  return {
    tagline: (typeof description === "string" && description.trim()) || "围绕当前材料讨论细节、核验依据",
    starters: starters?.length ? starters.map(item => `请结合当前材料，协助我完成「${item.trim()}」。`) : [
      "概括当前内容的核心要点",
      "指出这里可能存在的逻辑漏洞或缺失依据",
    ],
  };
}
