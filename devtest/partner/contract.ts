// Offline Dev Test example. Only harmless projections cross the simulated browser boundary.
export type Status = 'Attempted' | 'Meeting scheduled';
export type Command =
  | { action: 'view'; version: number }
  | { action: 'progress'; version: number; status: Status; nextContact: string };
export type Summary = Readonly<{
  label: string;
  city: 'Boulder';
  state: 'CO';
  version: number;
}>;
export type Result =
  | { kind: 'unavailable' }
  | { kind: 'summary'; referral: Summary }
  | { kind: 'viewed'; referral: Summary; viewedAt: string; attemptDate: string;
      customer: { name: string; phone: string; email: string };
      progress: null | { status: Status; nextContact: string; updatedAt: string } };
export type PartnerPort = {
  summary(): Promise<Result>;
  submit(command: Command): Promise<Result>;
};
