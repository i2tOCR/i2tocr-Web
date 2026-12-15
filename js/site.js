export function supportEmail({ name, email, subject, message }) {
  const heading = subject.trim().replace(/[\r\n]+/g, ' ');
  const body = `${message.trim()}\r\n\r\n${name.trim()}\r\nReply to: ${email.trim()}`;
  return `mailto:info-i2tocr@bardouei.space?subject=${encodeURIComponent(heading)}&body=${encodeURIComponent(body)}`;
}

function initSupport() {
  const form = document.getElementById('support-form');
  if (!form) return;
  form.hidden = false;
  const draft = document.getElementById('support-draft');
  const link = document.getElementById('support-draft-link');
  form.addEventListener('input', () => { draft.hidden = true; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    link.href = supportEmail(fields);
    draft.hidden = false;
    link.focus();
  });
}

function initParticles() {
  const canvas = document.getElementById('particles-canvas');
  if (!canvas) return;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const context = canvas.getContext('2d');
  if (!context) return;
  let frame;
  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize, { passive: true });
  const particles = Array.from({ length: 60 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    radius: Math.random() * 1.4 + 0.3,
    vx: (Math.random() - 0.5) * 0.44,
    vy: (Math.random() - 0.5) * 0.44,
    color: Math.random() > 0.55 ? '#6c5ce7' : '#00cec9',
  }));

  function draw() {
    const { width, height } = canvas;
    context.clearRect(0, 0, width, height);
    for (const particle of particles) {
      particle.x = (particle.x + particle.vx + width) % width;
      particle.y = (particle.y + particle.vy + height) % height;
      context.beginPath();
      context.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
      context.fillStyle = particle.color;
      context.globalAlpha = 0.3;
      context.fill();
    }
    frame = requestAnimationFrame(draw);
  }

  function updateAnimation() {
    cancelAnimationFrame(frame);
    if (motion.matches || document.hidden) {
      context.clearRect(0, 0, canvas.width, canvas.height);
    } else {
      frame = requestAnimationFrame(draw);
    }
  }
  motion.addEventListener('change', updateAnimation);
  document.addEventListener('visibilitychange', updateAnimation);
  updateAnimation();
}

if (typeof document !== 'undefined') {
  document.querySelectorAll('.year').forEach(element => { element.textContent = new Date().getFullYear(); });
  const header = document.querySelector('.site-header');
  if (header) {
    const updateHeader = () => header.classList.toggle('scrolled', window.scrollY > 40);
    window.addEventListener('scroll', updateHeader, { passive: true });
    updateHeader();
  }
  initSupport();
  initParticles();
}
