# 🛡️ FlashShield
### E-Commerce Flash Sale Protection System Using API Rate Limiting Algorithms

<p align="center">
  <strong>Protecting E-Commerce Applications from Sudden Traffic Spikes and Excessive API Requests</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Project-FlashShield-blue?style=for-the-badge" />
  <img src="https://img.shields.io/badge/Backend-Node.js-green?style=for-the-badge" />
  <img src="https://img.shields.io/badge/Database-MySQL-orange?style=for-the-badge" />
  <img src="https://img.shields.io/badge/Status-In%20Development-yellow?style=for-the-badge" />
</p>

---

## 📌 1. Introduction

FlashShield is a web-based API rate-limiting and traffic protection system designed for e-commerce applications, especially during flash sales.

During flash sales, thousands of users may access an application simultaneously to purchase limited-stock products. This sudden increase in traffic can overload the server, slow down response times, and affect application availability.

FlashShield addresses this problem by implementing different API rate-limiting algorithms to control incoming requests and protect backend services from excessive traffic.

The system provides a frontend dashboard, backend API services, database integration, and benchmarking tools to evaluate the performance of different rate-limiting algorithms.

## 🎯 2. Problem Statement

E-commerce applications frequently experience sudden traffic spikes during:

- Flash sales
- Festival offers
- Limited-time discounts
- Product launches
- Special promotional events

These situations can cause:

1. Excessive API requests.
2. Server overload.
3. Slow application response.
4. Unnecessary resource consumption.
5. Reduced application availability.

**Solution:** FlashShield controls incoming API requests using rate-limiting algorithms and helps maintain stable application performance.

## 💡 3. Project Objectives

- Develop an API rate-limiting system.
- Protect backend services from excessive requests.
- Implement multiple rate-limiting algorithms.
- Compare algorithm performance.
- Handle sudden traffic spikes.
- Integrate a database for application data.
- Provide a user-friendly dashboard.
- Evaluate performance through benchmark testing.

## ⚙️ 4. Key Features

### 4.1 API Rate Limiting
Controls how many requests a client can send within a specified time interval.

### 4.2 Multiple Algorithms
Implements three different rate-limiting approaches:
- Fixed Window
- Sliding Window
- Token Bucket

### 4.3 Traffic Management
Helps control excessive incoming requests during high-traffic situations.

### 4.4 Backend API
Provides server-side request processing and rate-limiting functionality.

### 4.5 Database Integration
Uses MySQL for database connectivity and application data management.

### 4.6 Performance Benchmarking
Includes benchmark scripts and results to evaluate algorithm performance.

### 4.7 Error Handling
Includes error-handling mechanisms for backend operations and database availability.

### 4.8 Frontend Dashboard
Provides a graphical interface for interacting with the FlashShield system.

## 🧠 5. Rate Limiting Algorithms

FlashShield implements three important algorithms.

### A. Fixed Window Algorithm

The Fixed Window algorithm divides time into fixed intervals.

**Working:**
1. A time window is created.
2. Incoming requests are counted.
3. Requests are allowed until the maximum limit is reached.
4. Additional requests are rejected.
5. The counter resets when the next window begins.

**Example:**

Maximum requests = 5 per minute.

| Request | Result |
|---|---|
| Request 1 | Allowed |
| Request 2 | Allowed |
| Request 3 | Allowed |
| Request 4 | Allowed |
| Request 5 | Allowed |
| Request 6 | Blocked |

### B. Sliding Window Algorithm

The Sliding Window algorithm tracks requests over a continuously moving time period.

**Working:**
1. Maintains request timestamps.
2. Checks requests within the current time window.
3. Removes expired timestamps.
4. Counts valid requests.
5. Allows or rejects new requests based on the configured limit.

**Advantage:** Provides smoother request control compared with fixed time intervals.

### C. Token Bucket Algorithm

The Token Bucket algorithm controls requests using a bucket containing tokens.

**Working:**
1. Tokens are added to the bucket at a configured rate.
2. Each incoming request consumes one token.
3. If a token is available, the request is allowed.
4. If no token is available, the request is rejected.
5. Tokens refill over time.

**Advantage:** Allows controlled bursts of requests while maintaining an average request rate.

## 📊 6. Algorithm Comparison

| Feature | Fixed Window | Sliding Window | Token Bucket |
|---|---|---|---|
| Time Management | Fixed intervals | Moving interval | Token refill |
| Request Tracking | Counter | Timestamps | Tokens |
| Burst Handling | Limited | Controlled | Supports bursts |
| Complexity | Simple | Moderate | Moderate |
| Main Purpose | Basic limiting | Smooth limiting | Flexible traffic control |

## 🏗️ 7. System Architecture

The FlashShield system follows a frontend-backend-database architecture.

```text
             USER
               |
               v
       FRONTEND DASHBOARD
               |
               v
          BACKEND API
               |
               v
       RATE LIMITING ENGINE
               |
       +-------+-------+
       |       |       |
       v       v       v
     Fixed  Sliding  Token
    Window  Window   Bucket
       |       |       |
       +-------+-------+
               |
               v
         REQUEST CHECK
               |
        +------+------+
        |             |
        v             v
      ALLOW         REJECT
        |             |
        v             v
    API Response  Rate Limit Response
               |
               v
           DATABASE
             MySQL
```

## 🛠️ 8. Technologies Used

| Technology | Purpose |
|---|---|
| JavaScript | Application development |
| Node.js | Backend runtime |
| Express.js | Backend API framework |
| MySQL | Database management |
| HTML | Webpage structure |
| CSS | Frontend styling |
| Git | Version control |
| GitHub | Source code hosting |
| Railway | Cloud deployment |

## 📂 9. Project Structure

```text
FlashShield/
│
├── backend/
│   ├── src/
│   │   ├── algorithms/
│   │   │   ├── fixedWindow.js
│   │   │   ├── slidingWindow.js
│   │   │   └── tokenBucket.js
│   │   │
│   │   ├── database/
│   │   ├── middleware/
│   │   └── server.js
│   │
│   └── tests/
│
├── frontend/
│
├── benchmarks/
│   ├── benchmark.js
│   └── results/
│
├── docs/
│
├── screenshots/
│
├── package.json
├── package-lock.json
└── README.md
```

## 🗄️ 10. Database Management

FlashShield uses MySQL as its database system.

The database is used for application data management and backend database connectivity.

Database configuration is maintained through environment variables.

**Database configuration includes:**
- Database host
- Database port
- Database name
- Database username
- Database password

Sensitive database credentials should never be committed to GitHub.

Use `.env.example` to document the required environment variables without exposing actual passwords.

## 📈 11. Performance Benchmarking

FlashShield includes a benchmarking module to evaluate the behavior of different rate-limiting algorithms.

Benchmarking helps understand how each algorithm handles incoming requests under different conditions.

**Evaluation areas:**
- Request processing time
- Throughput
- Allowed requests
- Rejected requests
- Algorithm execution performance

Benchmark results are maintained in the `benchmarks/results/` directory.

*Actual measured performance values should be added here after running the benchmark.*

## 🧪 12. Testing

The project includes test files for evaluating backend functionality.

Testing focuses on:

- Fixed Window algorithm.
- Sliding Window algorithm.
- Token Bucket algorithm.
- Backend error handling.
- Benchmark functionality.
- Database availability handling.

Run the test commands configured in the project package scripts.

## 🚀 13. Installation and Setup

### Prerequisites

Install the following:

- Node.js
- npm
- MySQL
- Git

### Step 1: Clone Repository

```bash
git clone https://github.com/Macharlakarthik03/Flashshield1.git
```

### Step 2: Navigate to Project

```bash
cd Flashshield1
```

### Step 3: Install Dependencies

```bash
npm install
```

### Step 4: Configure Environment Variables

Create your backend `.env` file using the `.env.example` template.

Configure your MySQL database credentials and other required settings.

### Step 5: Start Backend

```bash
npm run start:backend
```

### Step 6: Start Frontend

Navigate to the frontend directory and follow the scripts specified in its `package.json`.

## ☁️ 14. Deployment

FlashShield is intended for cloud deployment.

The deployment setup can include:

- **GitHub:** Source code repository.
- **Railway:** Backend application hosting.
- **MySQL:** Production database.
- **Frontend hosting:** A suitable static or frontend hosting provider.

Production environment variables must be configured in the hosting platform.

Deployment URLs will be added after successful deployment.

## 🔐 15. Security Considerations

- Protect backend APIs against excessive requests.
- Keep database credentials in environment variables.
- Avoid exposing sensitive configuration files.
- Validate incoming requests.
- Handle server errors properly.
- Restrict access to sensitive endpoints where required.

## 🔮 16. Future Enhancements

The following features can be added in future versions:

1. Redis-based distributed rate limiting.
2. Real-time traffic monitoring.
3. Advanced analytics dashboard.
4. User authentication and authorization.
5. IP-based request tracking.
6. Admin dashboard.
7. Cloud-based scalability.
8. Alert notifications for unusual traffic.
9. Advanced performance visualization.
10. Automated load testing.

## 🎓 17. Applications

FlashShield can be useful in:

- E-commerce applications.
- Online ticket booking systems.
- Banking and payment APIs.
- Food delivery applications.
- Online shopping platforms.
- Applications experiencing sudden traffic spikes.

## 👨‍💻 18. Developer

**Karthik**

B.Tech Student | Project Developer

GitHub: https://github.com/Macharlakarthik03

Project Repository: https://github.com/Macharlakarthik03/Flashshield1

---

## 📄 19. License

This project is developed for educational and academic purposes.

---

<p align="center">
  <strong>FlashShield – Smarter Traffic Control. Better Application Stability.</strong>
</p>
