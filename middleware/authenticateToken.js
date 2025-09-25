function verifyToken(req, res, next) {
  console.log('\n=== Incoming Request ===');
  console.log('Method:', req.method);
  console.log('Path:', req.path);
  console.log('Headers:', req.headers);
  
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    console.log('❌ No Authorization header found');
    return res.status(401).json({ message: 'Authorization header missing' });
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    console.log('❌ Malformed Authorization header');
    return res.status(401).json({ message: 'Token missing in Authorization header' });
  }

  console.log('🔑 Token received:', token);
  
  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) {
      console.log('❌ Token verification failed:', err.message);
      if (err.name === 'TokenExpiredError') {
        return res.status(403).json({ message: 'Token expired' });
      }
      return res.status(403).json({ 
        message: 'Invalid token',
        error: err.message 
      });
    }
    
    console.log('✅ Authenticated user:', user);
    req.user = user;
    next();
  });
}