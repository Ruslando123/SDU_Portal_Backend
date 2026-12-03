# SDU Course Registration Portal

## Opening

Good morning. My project is the SDU Course Registration Portal. At the start of a semester, many students want to choose their courses at the same time. The main question is simple. If a class has only 100 seats, can we give those seats to 100 students and still help everyone else?

## Show the live test

Let me show you how we test this. I choose how many students take part, how many faculties they come from, and how much time they have. I can also make one course very popular. Each test student moves at a different speed. Some students are still logging in while others are already choosing their courses.

On this chart, you can follow three things. The first line shows how many requests the students send each second. The second shows how many course registrations succeed. The third shows how many students enter their profiles. One student sends several requests to join a course, so these three lines can look very different.

If a class is full, the portal tells the student that there are no seats left. That is a correct answer. An error means that something went wrong, for example if a student sent a request and got no answer.

## Explain the result

In our local test, 40 students made 200 course choices. Ten students wanted the same four seats. Four got a seat, and six saw the message “class full.” In total, 194 registrations succeeded. The database matched all 200 answers.

In an earlier cloud test, 8,000 test students used the portal. Of these, 7,600 signed up for five courses each. The other 400 checked their schedules. We checked the database and found all 38,000 registrations.

For me, the most important result is that the student sees the right answer and the database shows the same result. Thank you.

## If someone asks

**Were these real students?** No. We created test accounts and used a tool called k6. It sends real requests to the portal.

**Did all 8,000 students click at the same second?** No. They arrived at different times. The number of students tells us how many people took part. The graph tells us how many requests they sent each second.

**What happens if two students want the last seat?** Only one student should get it. After the test, we compare the answers with the database to check who got each seat.
