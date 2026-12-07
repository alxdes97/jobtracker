import mongoose from '../db/mongoose.js';

/** How many times AutoKey has warned about a quiet job since its interviews last changed. */
const staleJobNoticeSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    job: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', required: true },
    count: { type: Number, default: 0 },
    lastNotifiedAt: { type: Date, required: true },
    /** The interview change these notices are about. A newer change starts the count over. */
    activityAt: { type: Date, required: true },
  },
  { timestamps: true },
);

staleJobNoticeSchema.index({ user: 1, job: 1 }, { unique: true });

export const StaleJobNotice = mongoose.model('StaleJobNotice', staleJobNoticeSchema);
