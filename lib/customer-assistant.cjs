// Only buyer consultations. Never gate shared model clients or image services here.
module.exports = () => process.env.AI_ASSISTANT_ENABLED === 'true';
