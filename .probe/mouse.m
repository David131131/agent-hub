#import <ApplicationServices/ApplicationServices.h>
static void post(CGEventType t, CGPoint p) {
  CGEventRef e = CGEventCreateMouseEvent(NULL, t, p, kCGMouseButtonLeft);
  CGEventPost(kCGHIDEventTap, e);
  CFRelease(e);
  usleep(80000);
}
int main(int argc, char **argv) {
  CGPoint p = CGPointMake(atof(argv[1]), atof(argv[2]));
  for (int i = 6; i >= 0; i--) post(kCGEventMouseMoved, CGPointMake(p.x - i * 4, p.y + i));
  if (argc > 3) { post(kCGEventLeftMouseDown, p); post(kCGEventLeftMouseUp, p); }
  return 0;
}
