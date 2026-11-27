/** @type {import('next').NextConfig} */
const nextConfig = {
  // student-demo.sh may set SDU_NEXT_DIST_DIR to avoid clashing with another dev server.
  distDir: process.env.SDU_NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
};
export default nextConfig;
