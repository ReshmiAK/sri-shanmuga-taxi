const { z } = require('zod');
const { normalizePhone } = require('../utils');

const phone = z
  .string()
  .transform((v, ctx) => {
    const p = normalizePhone(v);
    if (!p) ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit mobile number' });
    return p;
  });

const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  address: z.string().trim().min(1).max(300).optional(),
});

const tripFields = {
  pickup: point,
  drop: point,
  // Left out by the customer app: the server dispatches to the nearest driver of any type and
  // tells the customer the actual vehicle once one accepts. The dispatcher can still name a type
  // for a phone booking.
  vehicleType: z.string().min(1).max(30).optional(),
  tripType: z.enum(['local', 'outstation']).default('local'),
  roundTrip: z.boolean().default(false),
  days: z.number().int().min(1).max(15).default(1),
  paymentMethod: z.enum(['cash', 'upi']).default('cash'),
  scheduledAt: z.string().datetime({ offset: true }).optional(),
  notes: z.string().trim().max(500).optional(),
};

const estimate = z.object({
  pickup: point,
  drop: point,
  tripType: z.enum(['local', 'outstation']).default('local'),
  roundTrip: z.boolean().default(false),
  days: z.number().int().min(1).max(15).default(1),
  scheduledAt: z.string().datetime({ offset: true }).optional(),
});

const booking = z.object(tripFields);

const phoneBooking = z.object({
  ...tripFields,
  customerPhone: phone,
  customerName: z.string().trim().max(80).optional(),
  autoDispatch: z.boolean().default(true),
  driverId: z.number().int().positive().optional(),
});

const optionalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional();

const driverFields = {
  name: z.string().trim().min(1).max(80),
  licenceNo: z.string().trim().max(40).optional(),
  licenceExpiry: optionalDate,
};

// A driver is always created with a free company vehicle (vehicleId) and can later be moved to another.
const newDriver = z.object({ phone, ...driverFields, vehicleId: z.number().int().positive() });
const patchDriver = z
  .object({ ...driverFields, vehicleId: z.number().int().positive(), approved: z.boolean(), rejected: z.boolean(), rejectReason: z.string().trim().max(200) })
  .partial();

const vehicleFields = {
  vehicleType: z.string().trim().min(1).max(30),
  vehicleNumber: z.string().trim().min(3).max(20),
  vehicleModel: z.string().trim().max(60).optional(),
  seats: z.number().int().min(1).max(30).optional(),
  rcExpiry: optionalDate,
  insuranceExpiry: optionalDate,
};
const newVehicle = z.object(vehicleFields);
const patchVehicle = z.object({ ...vehicleFields, active: z.boolean() }).partial();

const fareRule = z.object({
  label: z.string().trim().min(1).max(40),
  seats: z.number().int().min(1).max(30),
  baseFare: z.number().min(0),
  baseKm: z.number().min(0),
  perKm: z.number().min(0),
  perMin: z.number().min(0),
  minFare: z.number().min(0),
  nightPercent: z.number().min(0).max(200),
  waitingPerMin: z.number().min(0),
  outstationPerKm: z.number().min(0),
  outstationMinKmDay: z.number().min(0),
  driverAllowanceDay: z.number().min(0),
  active: z.boolean(),
});

module.exports = { z, phone, estimate, booking, phoneBooking, newDriver, patchDriver, newVehicle, patchVehicle, fareRule };
