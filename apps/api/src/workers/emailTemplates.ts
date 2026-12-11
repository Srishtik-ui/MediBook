export interface RenderedEmail {
  text: string;
  html: string;
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderEmailTemplate(
  template: string,
  payload: Record<string, unknown>,
): RenderedEmail {
  const clinicName = String(payload.clinicName ?? 'MediBook Clinic');

  switch (template) {
    case 'DOCTOR_INVITATION': {
      const fullName = String(payload.fullName ?? 'Doctor');
      const specialtyName = String(payload.specialtyName ?? '');
      const inviteUrl = String(payload.inviteUrl ?? '');
      return {
        text: [
          `Hello ${fullName},`,
          '',
          `You have been invited to join ${clinicName} (${specialtyName}) on MediBook.`,
          `Accept your invitation and set your password here:`,
          inviteUrl,
          '',
          `This invitation link expires in 72 hours and can only be used once.`,
        ].join('\n'),
        html: `
          <div style="font-family:Inter,Arial,sans-serif;color:#17212B;max-width:560px;margin:0 auto;padding:24px;">
            <h2 style="margin:0 0 12px;font-size:20px;">Join ${escapeHtml(clinicName)}</h2>
            <p>Hello ${escapeHtml(fullName)},</p>
            <p>You have been invited to join <strong>${escapeHtml(clinicName)}</strong> (${escapeHtml(specialtyName)}) on MediBook.</p>
            <p style="margin:24px 0;">
              <a href="${escapeHtml(inviteUrl)}" style="background:#0F766E;color:#FFFFFF;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600;">
                Accept Invitation
              </a>
            </p>
            <p style="font-size:13px;color:#52606D;">This link expires in 72 hours and can only be used once.</p>
          </div>
        `,
      };
    }

    case 'APPOINTMENT_CONFIRMED': {
      const patientName = String(payload.patientName ?? 'Patient');
      const doctorName = String(payload.doctorName ?? 'Doctor');
      const localDateTime = String(payload.localDateTime ?? '');
      const myAppointmentsUrl = String(payload.myAppointmentsUrl ?? '');
      const appointmentId = String(payload.appointmentId ?? '');
      const consultationFeeInr =
        payload.consultationFeeInr !== undefined ? Number(payload.consultationFeeInr) : 500;
      const paymentStatus = String(payload.paymentStatus ?? 'PAID');
      const paymentMethod = String(payload.paymentMethod ?? 'UPI');
      const paymentReference = payload.paymentReference ? String(payload.paymentReference) : '';
      const paymentSummary = `${paymentStatus} via ${paymentMethod}${
        paymentReference ? ` (Ref: ${paymentReference})` : ''
      }`;
      return {
        text: [
          `Hello ${patientName},`,
          '',
          `Your in-person appointment at ${clinicName} is confirmed.`,
          `Reference: #${appointmentId}`,
          `Doctor: ${doctorName}`,
          `Date & Time: ${localDateTime} (Asia/Kolkata)`,
          `Consultation Fee: ₹${consultationFeeInr} (INR) · ${paymentSummary}`,
          myAppointmentsUrl ? `Manage your visit in My Appointments: ${myAppointmentsUrl}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        html: `
          <div style="font-family:Inter,Arial,sans-serif;color:#17212B;max-width:560px;margin:0 auto;padding:24px;">
            <h2 style="margin:0 0 12px;font-size:20px;color:#0F766E;">Appointment confirmed</h2>
            <p>Hello ${escapeHtml(patientName)},</p>
            <p>Your appointment at <strong>${escapeHtml(clinicName)}</strong> is confirmed.</p>
            <div style="background:#F7F8FA;border:1px solid #E2E8F0;border-radius:8px;padding:16px;margin:16px 0;">
              <p style="margin:4px 0;"><strong>Reference:</strong> #${escapeHtml(appointmentId)}</p>
              <p style="margin:4px 0;"><strong>Doctor:</strong> ${escapeHtml(doctorName)}</p>
              <p style="margin:4px 0;"><strong>Date &amp; Time:</strong> ${escapeHtml(localDateTime)} (Asia/Kolkata)</p>
              <p style="margin:4px 0;"><strong>Consultation Fee:</strong> ₹${escapeHtml(consultationFeeInr)} (INR) · ${escapeHtml(paymentSummary)}</p>
            </div>
            ${
              myAppointmentsUrl
                ? `<p style="margin:20px 0;"><a href="${escapeHtml(myAppointmentsUrl)}" style="background:#0F766E;color:#FFFFFF;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block;">View My Appointments</a></p>`
                : ''
            }
          </div>
        `,
      };
    }

    case 'APPOINTMENT_RESCHEDULED': {
      const patientName = String(payload.patientName ?? 'Patient');
      const doctorName = String(payload.doctorName ?? 'Doctor');
      const specialtyName = String(payload.specialtyName ?? '');
      const consultationRoom = String(payload.consultationRoom ?? '');
      const previousLocalDateTime = String(payload.previousLocalDateTime ?? '');
      const localDateTime = String(payload.localDateTime ?? '');
      const appointmentId = String(payload.appointmentId ?? '');
      const consultationFeeInr =
        payload.consultationFeeInr !== undefined ? Number(payload.consultationFeeInr) : 500;
      return {
        text: [
          `Hello ${patientName},`,
          '',
          `Your appointment at ${clinicName} has been rescheduled.`,
          `New Appointment ID: #${appointmentId}`,
          `Doctor: ${doctorName} (${specialtyName})`,
          `Previous Time: ${previousLocalDateTime} (Asia/Kolkata)`,
          `New Time: ${localDateTime} (Asia/Kolkata)`,
          `Consultation Fee: ₹${consultationFeeInr} (INR)`,
          consultationRoom ? `Room: ${consultationRoom}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        html: `
          <div style="font-family:Inter,Arial,sans-serif;color:#17212B;max-width:560px;margin:0 auto;padding:24px;">
            <h2 style="margin:0 0 12px;font-size:20px;color:#0F766E;">Appointment Rescheduled</h2>
            <p>Hello ${escapeHtml(patientName)},</p>
            <p>Your in-person visit at <strong>${escapeHtml(clinicName)}</strong> has been moved to a new time.</p>
            <div style="background:#F7F8FA;border:1px solid #E2E8F0;border-radius:8px;padding:16px;margin:16px 0;">
              <p style="margin:4px 0;"><strong>Reference:</strong> #${escapeHtml(appointmentId)}</p>
              <p style="margin:4px 0;"><strong>Doctor:</strong> ${escapeHtml(doctorName)} (${escapeHtml(specialtyName)})</p>
              <p style="margin:4px 0;"><strong>Previous Time:</strong> ${escapeHtml(previousLocalDateTime)} IST</p>
              <p style="margin:4px 0;"><strong>New Time:</strong> ${escapeHtml(localDateTime)} IST</p>
              <p style="margin:4px 0;"><strong>Consultation Fee:</strong> ₹${escapeHtml(consultationFeeInr)} (INR)</p>
              ${consultationRoom ? `<p style="margin:4px 0;"><strong>Location:</strong> ${escapeHtml(consultationRoom)}</p>` : ''}
            </div>
          </div>
        `,
      };
    }

    case 'APPOINTMENT_CANCELLED': {
      const patientName = String(payload.patientName ?? 'Patient');
      const doctorName = String(payload.doctorName ?? 'Doctor');
      const localDateTime = String(payload.localDateTime ?? '');
      const reason = payload.reason ? String(payload.reason) : '';
      const appointmentId = String(payload.appointmentId ?? '');
      return {
        text: [
          `Hello ${patientName},`,
          '',
          `Your appointment #${appointmentId} with ${doctorName} on ${localDateTime} (Asia/Kolkata) has been cancelled.`,
          reason ? `Reason: ${reason}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        html: `
          <div style="font-family:Inter,Arial,sans-serif;color:#17212B;max-width:560px;margin:0 auto;padding:24px;">
            <h2 style="margin:0 0 12px;font-size:20px;">Appointment Cancelled</h2>
            <p>Hello ${escapeHtml(patientName)},</p>
            <p>Your appointment <strong>#${escapeHtml(appointmentId)}</strong> with <strong>${escapeHtml(doctorName)}</strong> scheduled for <strong>${escapeHtml(localDateTime)} IST</strong> has been cancelled.</p>
            ${reason ? `<p style="color:#52606D;">Reason: ${escapeHtml(reason)}</p>` : ''}
          </div>
        `,
      };
    }

    default:
      return {
        text: JSON.stringify(payload),
        html: `<pre>${escapeHtml(JSON.stringify(payload, null, 2))}</pre>`,
      };
  }
}
