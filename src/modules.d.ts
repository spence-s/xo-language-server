declare module 'eslint-rule-docs' {
  type RuleDocResult = {
    url?: string;
  };

  type getRuleUrl = (ruleId?: string) => RuleDocResult;

  const getRuleUrl: getRuleUrl;

  export default getRuleUrl;
}
