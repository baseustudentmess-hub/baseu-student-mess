import { describe, expect, it } from 'vitest';
import { getInactiveAccountMessage } from '../authService';
import {
  canTransitionRegistrationStatus,
  validatePasswordStrength,
  validateSelfRegistrationInput,
} from '../onboardingService';

describe('Student Onboarding & Account Management Rules', () => {
  it('validates required self-registration fields without requiring a password', () => {
    const valid = validateSelfRegistrationInput(
      {
        fullName: 'Ananya Deshmukh',
        registrationNumber: 'base2026042',
        universityEmail: 'ananya.deshmukh@base.ac.in',
        programme: 'B.Sc. (Hons.) Economics',
        academicYear: '1st Year',
      },
      ['base.ac.in']
    );

    expect(valid.valid).toBe(true);
    expect(valid.errors).toEqual({});

    const missing = validateSelfRegistrationInput(
      {
        fullName: 'A',
        registrationNumber: '',
        universityEmail: 'invalid-email',
        programme: '',
        academicYear: '',
        mobileNumber: '123',
      },
      ['base.ac.in']
    );

    expect(missing.valid).toBe(false);
    expect(missing.errors.fullName).toBeTruthy();
    expect(missing.errors.registrationNumber).toBeTruthy();
    expect(missing.errors.universityEmail).toBeTruthy();
    expect(missing.errors.programme).toBeTruthy();
    expect(missing.errors.academicYear).toBeTruthy();
    expect(missing.errors.mobileNumber).toBeTruthy();
  });

  it('respects configurable university email domains rather than hardcoding', () => {
    const customDomainPass = validateSelfRegistrationInput(
      {
        fullName: 'Rohan Kulkarni',
        registrationNumber: 'BASE2025019',
        universityEmail: 'rohan@scholars.base.edu.in',
        programme: 'M.Sc. Economics',
        academicYear: '2nd Year',
      },
      ['scholars.base.edu.in']
    );
    expect(customDomainPass.valid).toBe(true);

    const rejectedGmail = validateSelfRegistrationInput(
      {
        fullName: 'Rohan Kulkarni',
        registrationNumber: 'BASE2025019',
        universityEmail: 'rohan@gmail.com',
        programme: 'M.Sc. Economics',
        academicYear: '2nd Year',
      },
      ['scholars.base.edu.in']
    );
    expect(rejectedGmail.valid).toBe(false);
    expect(rejectedGmail.errors.universityEmail).toContain('@scholars.base.edu.in');

    // Allows any valid email + password confirmation when domain list is empty/unconfirmed
    const unrestricted = validateSelfRegistrationInput(
      {
        fullName: 'Rohan Kulkarni',
        registrationNumber: 'BASE2025019',
        universityEmail: 'rohan@gmail.com',
        programme: 'M.Sc. Economics',
        academicYear: '2nd Year',
        batchName: '2025-30 PGE',
        password: 'BaseScholar2026',
        confirmPassword: 'BaseScholar2026',
      },
      []
    );
    expect(unrestricted.valid).toBe(true);

    const passwordMismatch = validateSelfRegistrationInput(
      {
        fullName: 'Rohan Kulkarni',
        registrationNumber: 'BASE2025019',
        universityEmail: 'rohan@gmail.com',
        programme: 'M.Sc. Economics',
        academicYear: '2nd Year',
        password: 'BaseScholar2026',
        confirmPassword: 'Different2026',
      },
      []
    );
    expect(passwordMismatch.valid).toBe(false);
    expect(passwordMismatch.errors.password).toMatch(/do not match/i);
  });

  it('enforces onboarding approval workflow transitions strictly', () => {
    expect(
      canTransitionRegistrationStatus(
        'pending_email_verification',
        'pending_admin_approval'
      )
    ).toBe(true);
    expect(
      canTransitionRegistrationStatus(
        'pending_admin_approval',
        'approved_pending_activation'
      )
    ).toBe(true);
    expect(
      canTransitionRegistrationStatus('approved_pending_activation', 'active')
    ).toBe(true);
    expect(
      canTransitionRegistrationStatus(
        'pending_admin_approval',
        'correction_requested'
      )
    ).toBe(true);
    expect(
      canTransitionRegistrationStatus(
        'correction_requested',
        'pending_admin_approval'
      )
    ).toBe(true);

    // Prevent skipping verification or manual committee approval
    expect(
      canTransitionRegistrationStatus('pending_email_verification', 'active')
    ).toBe(false);
    expect(
      canTransitionRegistrationStatus('pending_admin_approval', 'active')
    ).toBe(false);
    // Rejected applications cannot be directly activated
    expect(canTransitionRegistrationStatus('rejected', 'active')).toBe(false);
    expect(
      canTransitionRegistrationStatus('rejected', 'approved_pending_activation')
    ).toBe(false);
  });

  it('enforces password complexity and confirmation during single-use activation', () => {
    expect(validatePasswordStrength('short', 'short').valid).toBe(false);
    expect(
      validatePasswordStrength('alllowercase123', 'alllowercase123').valid
    ).toBe(false);
    expect(
      validatePasswordStrength('StrongPass123', 'DifferentPass123').valid
    ).toBe(false);
    expect(
      validatePasswordStrength('BaseScholar2026!', 'BaseScholar2026!')
    ).toEqual({
      valid: true,
      error: null,
    });
  });

  it('provides clear lock messages for suspended, deactivated, and pending accounts', () => {
    expect(getInactiveAccountMessage('suspended')).toMatch(/suspended/i);
    expect(getInactiveAccountMessage('deactivated')).toMatch(/deactivated/i);
    expect(getInactiveAccountMessage('pending')).toMatch(/pending|activation/i);
    expect(getInactiveAccountMessage('invited')).toMatch(/pending|activation/i);
  });
});
