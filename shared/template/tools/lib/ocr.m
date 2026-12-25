// 畫面文字辨識（macOS 內建的 Vision，不用安裝；lib/screen-read.mjs 編譯、執行）。
// 用法：ocr <圖>…　每個字一行：檔名<TAB>字<TAB>x,y,w,h（0–1，左上角起算）
#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
int main(int c, const char **v) { @autoreleasepool {
  NSLock *lk = [NSLock new];
  dispatch_queue_t q = dispatch_queue_create("ocr", DISPATCH_QUEUE_CONCURRENT);
  dispatch_semaphore_t sm = dispatch_semaphore_create(4);
  dispatch_group_t g = dispatch_group_create();
  for (int i = 1; i < c; i++) {
    NSString *p = [NSString stringWithUTF8String:v[i]];
    dispatch_semaphore_wait(sm, DISPATCH_TIME_FOREVER);
    dispatch_group_async(g, q, ^{ @autoreleasepool {
      VNRecognizeTextRequest *r = [VNRecognizeTextRequest new];
      r.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
      r.recognitionLanguages = @[@"zh-Hant", @"en-US"];
      r.usesLanguageCorrection = NO;
      r.minimumTextHeight = 0.008;
      VNImageRequestHandler *h = [[VNImageRequestHandler alloc] initWithURL:[NSURL fileURLWithPath:p] options:@{}];
      NSError *e = nil;
      [h performRequests:@[r] error:&e];
      NSMutableString *o = [NSMutableString string];
      if (e) [o appendFormat:@"%@\t!\t%@\n", p.lastPathComponent, e.localizedDescription];
      for (VNRecognizedTextObservation *x in r.results) {
        CGRect b = x.boundingBox;
        [o appendFormat:@"%@\t%@\t%.4f,%.4f,%.4f,%.4f\n", p.lastPathComponent, [x topCandidates:1].firstObject.string, b.origin.x, 1 - b.origin.y - b.size.height, b.size.width, b.size.height];
      }
      [lk lock]; fputs(o.UTF8String, stdout); [lk unlock];
      } dispatch_semaphore_signal(sm); });
  }
  dispatch_group_wait(g, DISPATCH_TIME_FOREVER);
} return 0; }
