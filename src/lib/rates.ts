// Rates the UC cost studies apply to a machine's average value each year. Kept in their own module
// so store.ts can use them without importing engine.ts (which imports store.ts for uid).

/** 0.710 percent property insurance: the rate the most recent UC studies state (six of the seven 2024 studies that state
 *  one, and 15 of the 19 from 2023; the 2024 organic North San Joaquin Valley almond update keeps 0.886). Their tables
 *  charge a tenth of it (insuranceSlip.ts); the planner charges the stated rate. Cited from INSURANCE_RATE_STUDY. */
export const STUDY_INSURANCE_RATE = 0.0071;
/** The study the insurance rate is cited from: 2024 Sacramento Valley almonds, page 11. */
export const INSURANCE_RATE_STUDY = 'almonds-2024sacvalleyalmonds7-5-24-final-draft';
export const STUDY_PROPERTY_TAX_RATE = 0.01;  // 1 percent county property tax
