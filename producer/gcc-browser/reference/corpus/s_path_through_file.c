/* A path that passes through a regular file does not exist on the reference
   system, so this include test is false there. */
#include <stdio.h>
#if __has_include(<stdio.h/../stdlib.h>)
#define THROUGH_FILE 1
#else
#define THROUGH_FILE 0
#endif
int main(void) {
  printf("%d\n", THROUGH_FILE);
  return 0;
}
