const nodemailer = require('nodemailer');
require('dotenv').config();

async function sendTestEmail() {
  let transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });

  try {
    let info = await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: 'mudassir3422@gmail.com',  // Replace with your personal email
      subject: 'Test Nodemailer - Nova Tech Robo',
      text: '✅ Email sending works successfully!'
    });
    console.log('✅ Test email sent:', info.response);
  } catch (error) {
    console.error('❌ Email test failed:', error);
  }
}

sendTestEmail();
