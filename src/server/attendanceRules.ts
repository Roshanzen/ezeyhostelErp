export type AttendanceSession = 'morning' | 'night_roll_call';
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'on_approved_leave';
export type MovementStatus = 'out' | 'returned';
export type LeaveType =
  | 'home_visit'
  | 'medical'
  | 'academic_official'
  | 'personal'
  | 'emergency';
export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'completed';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function validateLeaveDateWindow(input: {
  startDate: string;
  endDate: string;
}):
  | { valid: true; durationDays: number }
  | { valid: false; code: 'INVALID_LEAVE_DATES'; message: string } {
  const start = input.startDate.trim();
  const end = input.endDate.trim();
  if (!ISO_DATE_REGEX.test(start) || !ISO_DATE_REGEX.test(end)) {
    return {
      valid: false,
      code: 'INVALID_LEAVE_DATES',
      message: 'Leave start and end dates must use YYYY-MM-DD format.',
    };
  }

  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    return {
      valid: false,
      code: 'INVALID_LEAVE_DATES',
      message: 'Leave end date must be on or after the start date.',
    };
  }

  const durationDays = Math.floor((endMs - startMs) / 86_400_000) + 1;
  if (durationDays > 365) {
    return {
      valid: false,
      code: 'INVALID_LEAVE_DATES',
      message: 'Temporary leave duration cannot exceed 365 days.',
    };
  }

  return { valid: true, durationDays };
}

export function validateLeaveTransition(input: {
  currentStatus: LeaveStatus;
  nextStatus: LeaveStatus;
  actorIsResidentSelfOnly: boolean;
}):
  | { valid: true }
  | {
      valid: false;
      code: 'RESIDENT_APPROVAL_FORBIDDEN' | 'INVALID_LEAVE_TRANSITION';
      message: string;
    } {
  if (input.actorIsResidentSelfOnly) {
    if (input.currentStatus === 'pending' && input.nextStatus === 'cancelled') {
      return { valid: true };
    }
    return {
      valid: false,
      code: 'RESIDENT_APPROVAL_FORBIDDEN',
      message: 'Residents can only cancel their own pending leave requests.',
    };
  }

  const allowedTransitions: Record<LeaveStatus, LeaveStatus[]> = {
    pending: ['approved', 'rejected', 'cancelled'],
    approved: ['completed', 'cancelled'],
    rejected: [],
    cancelled: [],
    completed: [],
  };

  if (!allowedTransitions[input.currentStatus].includes(input.nextStatus)) {
    return {
      valid: false,
      code: 'INVALID_LEAVE_TRANSITION',
      message: `Cannot transition leave request from '${input.currentStatus}' to '${input.nextStatus}'.`,
    };
  }

  return { valid: true };
}

export function isDateWithinRange(dateIso: string, startDate: string, endDate: string): boolean {
  return dateIso >= startDate && dateIso <= endDate;
}

export function validateMovementDeparture(input: {
  residentHasOpenMovement: boolean;
  departedAt: Date;
  expectedReturnAt: Date;
}):
  | { valid: true }
  | {
      valid: false;
      code: 'RESIDENT_ALREADY_OUT' | 'INVALID_RETURN_TIMESTAMP';
      message: string;
    } {
  if (input.residentHasOpenMovement) {
    return {
      valid: false,
      code: 'RESIDENT_ALREADY_OUT',
      message:
        'Resident already has an open gate exit record without a logged return.',
    };
  }

  if (
    Number.isNaN(input.expectedReturnAt.getTime()) ||
    input.expectedReturnAt.getTime() <= input.departedAt.getTime()
  ) {
    return {
      valid: false,
      code: 'INVALID_RETURN_TIMESTAMP',
      message: 'Expected return time must be strictly after departure time.',
    };
  }

  return { valid: true };
}

export function computeMovementOverdue(
  status: MovementStatus,
  expectedReturnAt: string | Date,
  now: Date = new Date()
): boolean {
  if (status !== 'out') return false;
  const expected = expectedReturnAt instanceof Date ? expectedReturnAt : new Date(expectedReturnAt);
  if (Number.isNaN(expected.getTime())) return false;
  return now.getTime() > expected.getTime();
}

export interface AttendanceSummaryCounts {
  totalActiveResidents: number;
  present: number;
  absent: number;
  late: number;
  onApprovedLeave: number;
  unmarked: number;
}

export function computeAttendanceSummaryCounts(input: {
  totalActiveResidents: number;
  statuses: AttendanceStatus[];
}): AttendanceSummaryCounts {
  let present = 0;
  let absent = 0;
  let late = 0;
  let onApprovedLeave = 0;

  for (const status of input.statuses) {
    if (status === 'present') present += 1;
    else if (status === 'absent') absent += 1;
    else if (status === 'late') late += 1;
    else if (status === 'on_approved_leave') onApprovedLeave += 1;
  }

  const marked = present + absent + late + onApprovedLeave;
  const unmarked = Math.max(0, input.totalActiveResidents - marked);

  return {
    totalActiveResidents: input.totalActiveResidents,
    present,
    absent,
    late,
    onApprovedLeave,
    unmarked,
  };
}
