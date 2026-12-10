const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 5000;
const { app } = createApp();

app.listen(PORT, () => {
  console.log(`FlashShield backend running on http://localhost:${PORT}`);
});
