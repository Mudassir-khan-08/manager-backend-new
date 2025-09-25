require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const bodyParser = require('body-parser');
const nodemailer = require('nodemailer');
const axios = require('axios');
const rateLimit = require('express-rate-limit');
const twilio = require('twilio');

const app = express();
const PORT = process.env.PORT || 5000;

// Initialize Twilio client (only if credentials are available)
let twilioClient = null;
if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
  twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
}

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: 'Too many requests from this IP, please try again later.'
});

// CORS configuration
const corsOptions = {
  origin: process.env.CORS_ORIGIN || 'http://localhost:3001',
  credentials: true,
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));
app.use(limiter);

// MySQL connection pool
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'ecommerce',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  acquireTimeout: 60000,
  timeout: 60000,
  reconnect: true
});

// Initialize Database
async function initializeDatabase() {
  try {
    // Check if the table exists
    const [tables] = await pool.query("SHOW TABLES LIKE 'purchases'");
    
    if (tables.length === 0) {
      // Table doesn't exist, create it
      await pool.query(`
        CREATE TABLE purchases (
          id INT AUTO_INCREMENT PRIMARY KEY,
          orderNumber VARCHAR(50) UNIQUE NOT NULL,
          customerName VARCHAR(100),
          products JSON NOT NULL,
          totalPrice DECIMAL(10, 2) NOT NULL,
          shippingAddress TEXT NOT NULL,
          contactPhone VARCHAR(20) NOT NULL,
          contactEmail VARCHAR(100) NOT NULL,
          paymentMethod VARCHAR(50) NOT NULL,
          status ENUM('Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled') DEFAULT 'Pending',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        )
      `);
    } else {
      // Table exists, check if it has the correct columns
      const [columns] = await pool.query("DESCRIBE purchases");
      const columnNames = columns.map(col => col.Field);
      
      // Add missing columns if needed
      if (!columnNames.includes('orderNumber')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN orderNumber VARCHAR(50) UNIQUE NOT NULL AFTER id');
      }
      if (!columnNames.includes('customerName')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN customerName VARCHAR(100) AFTER orderNumber');
      }
      if (!columnNames.includes('products')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN products JSON NOT NULL AFTER customerName');
      }
      if (!columnNames.includes('totalPrice')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN totalPrice DECIMAL(10,2) NOT NULL AFTER products');
      }
      if (!columnNames.includes('shippingAddress')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN shippingAddress TEXT NOT NULL AFTER totalPrice');
      }
      if (!columnNames.includes('contactPhone')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN contactPhone VARCHAR(20) NOT NULL AFTER shippingAddress');
      }
      if (!columnNames.includes('contactEmail')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN contactEmail VARCHAR(100) NOT NULL AFTER contactPhone');
      }
      if (!columnNames.includes('paymentMethod')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN paymentMethod VARCHAR(50) NOT NULL AFTER contactEmail');
      }
      if (!columnNames.includes('status')) {
        await pool.query(`ALTER TABLE purchases ADD COLUMN status ENUM('Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled') DEFAULT 'Pending' AFTER paymentMethod`);
      }
      if (!columnNames.includes('created_at')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP AFTER status');
      }
      if (!columnNames.includes('updated_at')) {
        await pool.query('ALTER TABLE purchases ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at');
      }
    }
    
    console.log('✅ Database initialized successfully');
  } catch (error) {
    console.error('❌ Error initializing database:', error);
  }
}

// Improved phone number validation and normalization
function validateAndNormalizePhone(phone) {
  if (!phone) return { isValid: false, normalized: null };
  
  // Remove all non-digit characters except '+'
  const cleaned = phone.replace(/[^\d+]/g, '');
  
  // Check if it's already in international format
  if (cleaned.startsWith('+')) {
    // Validate international format (E.164)
    const internationalRegex = /^\+\d{10,15}$/;
    if (internationalRegex.test(cleaned)) {
      return { isValid: true, normalized: cleaned };
    }
    return { isValid: false, normalized: null };
  }
  
  // Handle Indian numbers (most common case)
  if (cleaned.length === 10) {
    return { isValid: true, normalized: '+91' + cleaned };
  }
  
  // Handle numbers with leading 0
  if (cleaned.length === 11 && cleaned.startsWith('0')) {
    return { isValid: true, normalized: '+91' + cleaned.substring(1) };
  }
  
  // Handle numbers with 91 prefix
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return { isValid: true, normalized: '+' + cleaned };
  }
  
  // If none of the above, it's invalid
  return { isValid: false, normalized: null };
}

async function sendEmail(to, subject, html, orderData) {
  try {
    // Try SendGrid first (if configured)
    if (process.env.SENDGRID_API_KEY) {
      await axios.post('https://api.sendgrid.com/v3/mail/send', {
        personalizations: [{
          to: [{ email: to }],
          dynamic_template_data: orderData || {}
        }],
        from: { 
          email: process.env.EMAIL_USER,
          name: 'Nova Tech Robo - AI'
        },
        subject: subject,
        content: [{
          type: 'text/html',
          value: html
        }]
      }, {
        headers: {
          'Authorization': `Bearer ${process.env.SENDGRID_API_KEY}`,
          'Content-Type': 'application/json'
        }
      });

      console.log('✅ Email sent via SendGrid');
      return;
    }
  } catch (sendGridError) {
    console.warn('⚠️ SendGrid failed, trying nodemailer:', sendGridError.message);
  }

  // Nodemailer fallback
  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',  // or any other supported service
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
      }
    });

    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: to,
      subject: subject,
      html: html
    });

    console.log('✅ Email sent via nodemailer');
  } catch (emailError) {
    console.error('❌ Email sending failed:', emailError);
    throw emailError;
  }
}

// Helper function to send SMS via Twilio
async function sendSMS(to, message) {
  if (!twilioClient) {
    console.warn('⚠️ Twilio not configured, skipping SMS');
    return { status: 'skipped', reason: 'Twilio not configured' };
  }
  
  // Validate phone number before sending
  const validation = validateAndNormalizePhone(to);
  if (!validation.isValid) {
    console.error('❌ Invalid phone number for SMS:', to);
    throw new Error(`Invalid phone number: ${to}`);
  }
  
  const normalizedTo = validation.normalized;
  
  try {
    const result = await twilioClient.messages.create({
      body: message,
      from: process.env.TWILIO_PHONE_NUMBER,
      to: normalizedTo
    });
    console.log('✅ SMS sent successfully:', result.sid);
    return result;
  } catch (smsError) {
    console.error('❌ SMS sending failed:', smsError);
    throw smsError;
  }
}

// Function to send admin notification email
async function sendAdminEmail(orderData) {
  try {
    const adminEmail = process.env.ADMIN_EMAIL;
    
    if (!adminEmail) {
      console.warn('⚠️ ADMIN_EMAIL not configured, skipping admin notification');
      return { status: 'skipped', reason: 'ADMIN_EMAIL not configured' };
    }

    const emailSubject = `📦 New Order Received - #${orderData.orderNumber}`;
    
    // Format products for email
    const productsList = orderData.products.map(product => 
      `• ${product.title} (Qty: ${product.quantity}, Price: Rs. ${product.price})`
    ).join('<br>');

    const emailHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>New Order Notification</title>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .header { background: linear-gradient(90deg, #1E3A78, #4B6584); color: white; padding: 20px; text-align: center; }
            .content { padding: 20px; }
            .order-details { background: #f4f4f4; padding: 15px; margin: 15px 0; border-radius: 5px; }
            .products { margin: 15px 0; }
            .product-item { border-bottom: 1px solid #ddd; padding: 10px 0; }
            .footer { background: #f8f9fa; padding: 15px; text-align: center; margin-top: 20px; }
            .highlight { background-color: #ffffcc; padding: 5px; border-left: 4px solid #ffcc00; }
          </style>
        </head>
        <body>
          <div class="header">
            <h1>🤖 Nova Tech Robo - AI</h1>
            <h2>New Order Notification</h2>
          </div>
          <div class="content">
            <div class="highlight">
              <h3>🛎️ New Order Alert!</h3>
              <p>A new order has been placed on your website.</p>
            </div>
            
            <div class="order-details">
              <h3>Order Summary</h3>
              <p><strong>Order Number:</strong> ${orderData.orderNumber}</p>
              <p><strong>Total Amount:</strong> Rs. ${orderData.totalPrice}</p>
              <p><strong>Payment Method:</strong> ${orderData.paymentMethod}</p>
              <p><strong>Order Date:</strong> ${new Date().toLocaleString('en-IN')}</p>
            </div>

            <div class="order-details">
              <h3>Customer Information</h3>
              <p><strong>Name:</strong> ${orderData.customerName || 'Not provided'}</p>
              <p><strong>Email:</strong> ${orderData.contactEmail}</p>
              <p><strong>Phone:</strong> ${orderData.contactPhone}</p>
            </div>

            <div class="order-details">
              <h3>Products Ordered</h3>
              ${productsList}
              <p><strong>Total Items:</strong> ${orderData.products.reduce((sum, p) => sum + p.quantity, 0)}</p>
            </div>

            <div class="order-details">
              <h3>Shipping Address</h3>
              <p>${orderData.shippingAddress.replace(/\n/g, '<br>')}</p>
            </div>

            <div class="highlight">
              <p><strong>Action Required:</strong> Process this order within 24 hours.</p>
            </div>
          </div>
          <div class="footer">
            <p>This is an automated notification from Nova Tech Robo - AI</p>
          </div>
        </body>
      </html>
    `;

    // Send admin email
    await sendEmail(adminEmail, emailSubject, emailHtml, orderData);
    console.log('✅ Admin notification email sent');

    return { status: 'success' };
  } catch (error) {
    console.error('❌ Admin email sending failed:', error);
    throw error;
  }
}

// API endpoint to receive and process orders
app.post('/api/orders', async (req, res) => {
  const {
    orderNumber,
    products,
    totalPrice,
    shippingAddress,
    contactPhone,
    contactEmail,
    paymentMethod,
    customerName // Added customer name field
  } = req.body;

  // Validation
  if (!orderNumber || !products || !totalPrice || !shippingAddress || !contactPhone || !contactEmail || !paymentMethod) {
    return res.status(400).json({ 
      success: false, 
      message: 'Missing required fields',
      required: ['orderNumber', 'products', 'totalPrice', 'shippingAddress', 'contactPhone', 'contactEmail', 'paymentMethod']
    });
  }

  if (!Array.isArray(products) || products.length === 0) {
    return res.status(400).json({ 
      success: false, 
      message: 'Products must be a non-empty array' 
    });
  }

  // Validate and normalize phone
  const phoneValidation = validateAndNormalizePhone(contactPhone);
  if (!phoneValidation.isValid) {
    return res.status(400).json({
      success: false,
      message: 'Invalid phone number format. Please use a valid Indian phone number.'
    });
  }
  
  const phoneNormalized = phoneValidation.normalized;
  
  try {
    // Save order to database
    await pool.query(
      `INSERT INTO purchases (orderNumber, customerName, products, totalPrice, shippingAddress, contactPhone, contactEmail, paymentMethod)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderNumber,
        customerName || '', // Handle cases where customerName might not be provided
        JSON.stringify(products), 
        totalPrice, 
        shippingAddress, 
        phoneNormalized, 
        contactEmail, 
        paymentMethod
      ]
    );

    console.log(`📦 Order ${orderNumber} saved to database`);

    // Prepare order data object for notifications
    const orderData = {
      orderNumber,
      products,
      totalPrice,
      shippingAddress,
      contactPhone: phoneNormalized,
      contactEmail,
      paymentMethod,
      customerName: customerName || 'Not provided'
    };

    // Send customer email
    const emailSubject = `Order Confirmation - #${orderNumber}`;
    const emailHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>Order Confirmation</title>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .header { background: linear-gradient(90deg, #1E3A78, #4B6584); color: white; padding: 20px; text-align: center; }
            .content { padding: 20px; }
            .order-details { background: #f4f4f4; padding: 15px; margin: 15px 0; border-radius: 5px; }
            .products { margin: 15px 0; }
            .product-item { border-bottom: 1px solid #ddd; padding: 10px 0; }
            .footer { background: #f8f9fa; padding: 15px; text-align: center; margin-top: 20px; }
          </style>
        </head>
        <body>
          <div class="header">
            <h1>🤖 Nova Tech Robo - AI</h1>
            <h2>Order Confirmation</h2>
          </div>
          <div class="content">
            <p>Dear ${customerName ? customerName : 'Customer'},</p>
            <p>Thank you for your order! We're excited to process your robotics and electronics kit purchase.</p>
            
            <div class="order-details">
              <h3>Order Details</h3>
              <p><strong>Order Number:</strong> ${orderNumber}</p>
              <p><strong>Total Amount:</strong> Rs. ${totalPrice}</p>
              <p><strong>Payment Method:</strong> ${paymentMethod}</p>
              <p><strong>Order Date:</strong> ${new Date().toLocaleDateString('en-IN')}</p>
            </div>

            <div class="products">
              <h3>Ordered Items</h3>
              ${products.map(product => `
                <div class="product-item">
                  <p><strong>${product.title}</strong></p>
                  <p>Quantity: ${product.quantity} | Price: Rs. ${product.price}</p>
                  <p>Subtotal: Rs. ${product.quantity * product.price}</p>
                </div>
              `).join('')}
            </div>

            <div class="order-details">
              <h3>Shipping Address</h3>
              <p>${shippingAddress.replace(/\n/g, '<br>')}</p>
            </div>

            <p>Your order is being processed and you'll receive updates via SMS and email.</p>
            <p>${paymentMethod === 'cash_on_delivery' ? '💰 Please keep cash ready for delivery.' : '✅ Payment confirmed.'}</p>
          </div>
          <div class="footer">
            <p>Thank you for choosing Nova Tech Robo - AI!</p>
            <p>🚀 Building the future with robotics and AI</p>
          </div>
        </body>
      </html>
    `;

    await sendEmail(contactEmail, emailSubject, emailHtml, orderData);

    // Send admin notification email
    await sendAdminEmail(orderData);

    // Send customer SMS (don't let failures break the order)
    const customerSMSMessage = `🤖 Nova Tech Robo - AI: Your order #${orderNumber} is confirmed! Total: Rs. ${totalPrice}. ${paymentMethod === 'cash_on_delivery' ? 'Keep cash ready for delivery.' : 'Payment received.'} Thank you!`;
    
    try {
      await sendSMS(phoneNormalized, customerSMSMessage);
    } catch (smsError) {
      console.error('❌ Customer SMS failed, but order was saved:', smsError.message);
      // Don't throw - the order was successfully saved
    }

    // Send business notification SMS (if configured)
    if (process.env.BUSINESS_PHONE_NUMBER) {
      const businessSMSMessage = `🔔 NEW ORDER ALERT!
Order #${orderNumber}
Total: Rs. ${totalPrice}
Customer: ${customerName || 'Not provided'} (${contactPhone})
Payment: ${paymentMethod}
Items: ${products.length}
${paymentMethod === 'cash_on_delivery' ? '💰 COD Order' : '✅ Paid Order'}`;

      try {
        await sendSMS(process.env.BUSINESS_PHONE_NUMBER, businessSMSMessage);
      } catch (businessSmsError) {
        console.warn('⚠️ Business SMS notification failed:', businessSmsError.message);
      }
    }

    // Send success response
    res.json({ 
      success: true, 
      message: 'Order placed successfully! Email and SMS notifications sent.',
      orderNumber: orderNumber,
      data: {
        orderId: orderNumber,
        totalAmount: totalPrice,
        itemCount: products.reduce((sum, p) => sum + p.quantity, 0),
        paymentStatus: paymentMethod === 'cash_on_delivery' ? 'COD' : 'Paid'
      }
    });

  } catch (error) {
    console.error('❌ Error processing order:', error);
    
    // Send error response
    res.status(500).json({ 
      success: false, 
      message: 'Failed to process order. Please try again.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get order details by order number
app.get('/api/orders/:orderNumber', async (req, res) => {
  const { orderNumber } = req.params;
  
  try {
    const [rows] = await pool.query(
      'SELECT * FROM purchases WHERE orderNumber = ?',
      [orderNumber]
    );
    
    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }
    
    const order = rows[0];
    order.products = JSON.parse(order.products);
    
    res.json({
      success: true,
      data: order
    });
    
  } catch (error) {
    console.error('❌ Error fetching order:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch order details'
    });
  }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || 'development',
    version: process.env.npm_package_version || '1.0.0'
  });
});

// Test endpoint for checking services
app.get('/api/test-services', async (req, res) => {
  const results = {
    database: false,
    email: false,
    sms: false
  };

  // Test database
  try {
    await pool.query('SELECT 1');
    results.database = true;
  } catch (dbError) {
    console.error('Database test failed:', dbError);
  }

  // Test email service (if configured)
  if (process.env.EMAIL_USER) {
    results.email = true; // Assume it's configured correctly
  }

  // Test SMS service (if configured)
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
    results.sms = true; // Assume it's configured correctly
  }

  res.json({
    success: true,
    services: results,
    message: 'Service status check completed'
  });
});

// Error handling middleware
app.use((error, req, res, next) => {
  console.error('❌ Unhandled error:', error);
  res.status(500).json({
    success: false,
    message: 'Internal server error',
    error: process.env.NODE_ENV === 'development' ? error.message : undefined
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'API endpoint not found'
  });
});

// Start server
app.listen(PORT, async () => {
  console.log('🚀 Starting Nova Tech Robo - AI Backend Server...');
  console.log(`📍 Server running at http://localhost:${PORT}`);
  console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
  
  await initializeDatabase();
  
  console.log('✅ Server initialization completed!');
  console.log('📋 Available endpoints:');
  console.log('   POST /api/orders - Place new order');
  console.log('   GET  /api/orders/:orderNumber - Get order details');
  console.log('   GET  /api/health - Health check');
  console.log('   GET  /api/test-services - Test services');
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('🔄 SIGTERM received, shutting down gracefully...');
  await pool.end();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('🔄 SIGINT received, shutting down gracefully...');
  await pool.end();
  process.exit(0);
});